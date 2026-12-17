const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const uploadDir = path.join(__dirname, "../../uploads/products");
fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.mimetype)) return cb(new Error("Upload a JPG, PNG or WEBP image."));
    cb(null, true);
  }
});

const GRADES = ["A", "B", "C"];
const REVIEW_FIELDS = ["name", "category", "description", "image_url", "harvest_date", "origin_place", "is_organic", "quality_grade"];

function parseFields(body, existing = {}) {
  const pick = (key, fallback) => (body[key] === undefined ? fallback : body[key]);
  const grade = pick("quality_grade", existing.quality_grade ?? "");
  const harvest = pick("harvest_date", existing.harvest_date ? new Date(existing.harvest_date).toISOString().slice(0, 10) : "");
  return {
    name: String(pick("name", existing.name) ?? "").trim(),
    category: String(pick("category", existing.category) ?? "").trim(),
    description: String(pick("description", existing.description) ?? ""),
    price: Number(pick("price", existing.price)),
    min_quantity: Number(pick("min_quantity", existing.min_quantity)),
    stock_quantity: Number(pick("stock_quantity", existing.stock_quantity)),
    unit: String(pick("unit", existing.unit) || "kg").trim().slice(0, 30),
    harvest_date: harvest ? String(harvest).slice(0, 10) : null,
    origin_place: String(pick("origin_place", existing.origin_place) ?? "").trim().slice(0, 160) || null,
    is_organic: [true, 1, "1", "true", "on"].includes(pick("is_organic", existing.is_organic)) ? 1 : 0,
    quality_grade: GRADES.includes(grade) ? grade : null
  };
}

function validate(f) {
  if (!f.name || !f.category) return "Enter the product name and category.";
  if (!Number.isFinite(f.price) || f.price <= 0) return "Enter a valid price.";
  if (!Number.isInteger(f.min_quantity) || f.min_quantity < 1) return "Minimum quantity must be a whole number of 1 or more.";
  if (!Number.isInteger(f.stock_quantity) || f.stock_quantity < 0) return "Stock must be a whole number.";
  if (f.harvest_date && (!/^\d{4}-\d{2}-\d{2}$/.test(f.harvest_date) || new Date(f.harvest_date) > new Date())) {
    return "Harvest date must be a valid date that is not in the future.";
  }
  return null;
}

// Public catalogue: only admin-approved listings from verified, active farmers.
router.get("/", async (req, res) => {
  try {
    const q = `%${req.query.q || ""}%`;
    const params = [q, q];
    let farmerFilter = "";
    if (req.query.farmer_id) {
      farmerFilter = "AND p.farmer_id = ?";
      params.push(Number(req.query.farmer_id));
    }
    const [rows] = await pool.query(
      `SELECT p.id, p.farmer_id, p.name, p.category, p.description, p.price, p.min_quantity, p.stock_quantity,
              p.unit, p.image_url, p.harvest_date, p.origin_place, p.is_organic, p.quality_grade, p.created_at,
              u.farm_name AS farmer_name, u.username AS farmer_username,
              (u.verification_status = 'verified') AS farmer_verified,
              (SELECT ROUND(AVG(r.rating),1) FROM reviews r WHERE r.farmer_id = p.farmer_id) AS farmer_rating,
              (SELECT COUNT(*) FROM reviews r WHERE r.farmer_id = p.farmer_id) AS farmer_review_count
       FROM products p JOIN users u ON u.id = p.farmer_id
       WHERE p.is_active = 1 AND p.verification_status = 'approved'
         AND u.verification_status = 'verified' AND u.account_status = 'active'
         AND (p.name LIKE ? OR p.category LIKE ?) ${farmerFilter}
       ORDER BY p.created_at DESC`,
      params
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Unable to load products." }); }
});

router.get("/mine", requireRole("farmer"), async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT * FROM products WHERE farmer_id=? ORDER BY id DESC", [req.session.user.id]);
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Unable to load your products." }); }
});

router.post("/", requireRole("farmer"), upload.single("image"), async (req, res) => {
  try {
    const f = parseFields(req.body);
    const problem = validate(f);
    if (problem) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ message: problem });
    }
    const imagePath = req.file ? `/uploads/products/${req.file.filename}` : (req.body.image_url || null);
    // Every new listing starts as "pending" until an admin reviews it.
    const [r] = await pool.query(
      `INSERT INTO products (farmer_id,name,category,description,price,min_quantity,stock_quantity,unit,image_url,
                             harvest_date,origin_place,is_organic,quality_grade,verification_status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending')`,
      [req.session.user.id, f.name, f.category, f.description, f.price, f.min_quantity, f.stock_quantity, f.unit,
       imagePath, f.harvest_date, f.origin_place, f.is_organic, f.quality_grade]);
    res.status(201).json({ id: r.insertId, message: "Product submitted. It will appear in the marketplace once an admin approves it." });
  } catch (e) { console.error(e); if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); res.status(500).json({ message: "Could not add product." }); }
});

router.put("/:id", requireRole("farmer"), upload.single("image"), async (req, res) => {
  try {
    const [existingRows] = await pool.query("SELECT * FROM products WHERE id=? AND farmer_id=?", [req.params.id, req.session.user.id]);
    if (!existingRows.length) { if (req.file) fs.unlinkSync(req.file.path); return res.status(404).json({ message: "Product not found." }); }
    const existing = existingRows[0];

    const f = parseFields(req.body, existing);
    const problem = validate(f);
    if (problem) { if (req.file) fs.unlinkSync(req.file.path); return res.status(400).json({ message: problem }); }

    const imagePath = req.file ? `/uploads/products/${req.file.filename}` : (req.body.image_url || existing.image_url || null);
    const next = { ...f, image_url: imagePath };

    // Changing what buyers rely on to judge quality sends the listing back for review.
    const normalise = (v) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
    const needsReview = REVIEW_FIELDS.some((k) => normalise(next[k]) !== normalise(existing[k]));
    const status = needsReview ? "pending" : existing.verification_status;

    await pool.query(
      `UPDATE products SET name=?,category=?,description=?,price=?,min_quantity=?,stock_quantity=?,unit=?,image_url=?,
              harvest_date=?,origin_place=?,is_organic=?,quality_grade=?,is_active=?,
              verification_status=?, review_note=IF(?, NULL, review_note), reviewed_by=IF(?, NULL, reviewed_by), reviewed_at=IF(?, NULL, reviewed_at)
       WHERE id=? AND farmer_id=?`,
      [f.name, f.category, f.description, f.price, f.min_quantity, f.stock_quantity, f.unit, imagePath,
       f.harvest_date, f.origin_place, f.is_organic, f.quality_grade, req.body.is_active === "false" ? 0 : 1,
       status, needsReview, needsReview, needsReview, req.params.id, req.session.user.id]);
    res.json({ message: needsReview ? "Product updated and sent back for admin review." : "Product updated." });
  } catch (e) { console.error(e); if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); res.status(500).json({ message: "Could not update product." }); }
});

router.delete("/:id", requireRole("farmer"), async (req, res) => {
  try {
    const [r] = await pool.query("UPDATE products SET is_active=0 WHERE id=? AND farmer_id=?", [req.params.id, req.session.user.id]);
    if (!r.affectedRows) return res.status(404).json({ message: "Product not found." });
    res.json({ message: "Product removed from sale." });
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not remove product." }); }
});
router.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return res.status(400).json({ message: "Image must be 5 MB or smaller." });
  if (err) return res.status(400).json({ message: err.message || "Image upload failed." });
});
module.exports = router;
