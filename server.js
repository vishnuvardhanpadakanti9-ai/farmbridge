require("dotenv").config();
const express = require("express");
const session = require("express-session");
const cors = require("cors");
const path = require("path");
const pool = require("./src/db");
const authRoutes = require("./src/routes/auth");
const productRoutes = require("./src/routes/products");
const orderRoutes = require("./src/routes/orders");
const addressRoutes = require("./src/routes/addresses");
const deliveryRoutes = require("./src/routes/deliveries");
const captainRoutes = require("./src/routes/captain");
const notificationRoutes = require("./src/routes/notifications");
const adminRoutes = require("./src/routes/admin");

const app = express();
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    secret: process.env.SESSION_SECRET || "change-this-development-secret",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 24 * 60 * 60 * 1000 }
  })
);

app.use(express.static(path.join(__dirname, "public")));
app.use("/captain", express.static(path.join(__dirname, "captain")));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", database: "connected" });
  } catch {
    res.status(500).json({ status: "error", database: "disconnected" });
  }
});

app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/addresses", addressRoutes);
app.use("/api/deliveries", deliveryRoutes);
app.use("/api/captain", captainRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin", adminRoutes);

app.get("/captain", (_req, res) => res.sendFile(path.join(__dirname, "captain", "index.html")));
app.get("/captain/*", (_req, res) => res.sendFile(path.join(__dirname, "captain", "index.html")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`FarmBridge running at http://localhost:${port}`);
  console.log(`FarmBridge Captain App running at http://localhost:${port}/captain`);
});
