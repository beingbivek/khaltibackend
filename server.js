import express from "express";
import axios from "axios";
import cors from "cors";

const app = express();
app.use(cors());
app.use(express.json());

app.get("/", (req, res) => res.send("OK"));

app.post("/verify-khalti", async (req, res) => {
  try {
    const { token, amount } = req.body;
    if (!token || !amount) return res.status(400).json({ ok: false, code: "INVALID_ARGUMENT" });

    const secret = process.env.KHALTI_SECRET_KEY;
    if (!secret) return res.status(500).json({ ok: false, code: "NO_SECRET" });

    const resp = await axios.post(
      "https://khalti.com/api/v2/payment/verify/",
      { token, amount },
      {
        headers: { Authorization: `Key ${secret}` },
        timeout: 15000,
      }
    );

    return res.json({ ok: true, khalti: resp.data });
  } catch (e) {
    const data = e?.response?.data;
    return res.status(400).json({
      ok: false,
      code: "KHALTI_VERIFY_FAILED",
      message: data?.detail || e.message,
      details: data,
    });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("Server running on", port));
