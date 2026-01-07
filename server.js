import express from "express";
import cors from "cors";
import axios from "axios";
import admin from "firebase-admin";

const app = express();
app.use(cors());
app.use(express.json());

// ---------- Firebase Admin init (from env JSON) ----------
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!serviceAccountJson) {
  console.error("Missing FIREBASE_SERVICE_ACCOUNT_JSON env var");
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(serviceAccountJson)),
});

const db = admin.firestore();

// ---------- Helpers ----------
function bad(res, code, message, details = null, status = 400) {
  return res.status(status).json({ ok: false, code, message, details });
}

async function getUidFromBearer(req) {
  const auth = req.headers.authorization || "";
  const match = auth.match(/^Bearer (.+)$/);
  if (!match) return null;

  const idToken = match[1];
  const decoded = await admin.auth().verifyIdToken(idToken);
  return decoded.uid;
}

// ---------- Routes ----------
app.get("/", (req, res) => res.json({ ok: true, name: "khalti-backend" }));

// Secure endpoint: verifies payment + upgrades user's plan
app.post("/verify-khalti-and-upgrade", async (req, res) => {
  try {
    // 1) Auth (must be logged in)
    const uid = await getUidFromBearer(req);
    if (!uid) return bad(res, "UNAUTHENTICATED", "Login required.", null, 401);

    // 2) Input
    const { token, amount } = req.body || {};
    if (!token || !amount) {
      return bad(res, "INVALID_ARGUMENT", "token and amount are required.");
    }

    // 3) Plan pricing rule
    const EXPECTED_AMOUNT = Number(process.env.PRO_AMOUNT_PAISA || "50000");
    if (Number(amount) !== EXPECTED_AMOUNT) {
      return bad(res, "AMOUNT_MISMATCH", `Expected ${EXPECTED_AMOUNT} paisa.`);
    }

    // 4) Khalti verify
    const secretKey = process.env.KHALTI_SECRET_KEY;
    if (!secretKey) return bad(res, "NO_SECRET", "Khalti secret not configured.", null, 500);

    let khaltiResp;
    try {
      khaltiResp = await axios.post(
        "https://khalti.com/api/v2/payment/verify/",
        { token, amount },
        {
          headers: { Authorization: `Key ${secretKey}` },
          timeout: 15000,
        }
      );
    } catch (err) {
      const details = err?.response?.data || err?.message;
      return bad(res, "KHALTI_VERIFY_FAILED", "Khalti verification failed.", details, 400);
    }

    // 5) Prevent double-use token (idempotency)
    const existing = await db.collection("payments").where("token", "==", token).limit(1).get();
    if (!existing.empty) {
      return bad(res, "DUPLICATE_TOKEN", "This payment token was already used.", null, 409);
    }

    // 6) Upgrade user + store payment record (transaction)
    const now = admin.firestore.Timestamp.now();
    const expiry = admin.firestore.Timestamp.fromDate(
      new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    );

    const userRef = db.collection("users").doc(uid);
    const payRef = db.collection("payments").doc();

    await db.runTransaction(async (tx) => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) {
        // If user doc doesn’t exist yet, create minimal
        tx.set(userRef, {
          plan: "free",
          role: "user",
          createdAt: now,
        }, { merge: true });
      }

      tx.set(payRef, {
        userId: uid,
        provider: "khalti",
        token,
        amountPaisa: Number(amount),
        amountRs: Number(amount) / 100,
        planGranted: "pro",
        validUntil: expiry,
        createdAt: now,
        khalti: khaltiResp.data, // keep for audit (optional)
      });

      tx.set(userRef, {
        plan: "pro",
        planExpiry: expiry,
        updatedAt: now,
      }, { merge: true });
    });

    return res.json({
      ok: true,
      plan: "pro",
      planExpiry: expiry.toDate().toISOString(),
    });
  } catch (e) {
    console.error("SERVER_ERROR", e);
    return bad(res, "SERVER_ERROR", "Unexpected server error.", String(e), 500);
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("Backend running on", port));
