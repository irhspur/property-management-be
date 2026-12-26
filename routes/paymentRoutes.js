const express = require("express");
const router = express.Router();
const authorize = require("../middleware/authorization");
const { paymentValidationRules, bulkPaymentValidationRules } = require("../middleware/validations");
const validate = require("../middleware/validate");
const { receiptsUpload } = require("../config/multer");

const {
  createPayment,
  createBulkPayment,
  updatePayment,
  deletePayment,
  getPayment,
  getPaymentsForAgreement,
  getStatement,
  getLedger,
  getLedgerSummary,
  getArrears,
  getReceipts,
  uploadReceipts,
  getReceiptViewUrl,
  deleteReceipt,
} = require("../controllers/paymentController");

// Ledger — flat, cross-Agreement (Q17-Q19). Registered before the nested
// :tenantId routes below only for readability; Express doesn't need the
// ordering since "/payments" and "/tenant/..." can't collide.
router.get("/payments", authorize(["admin", "property_owner"]), getLedger);
router.get("/payments/summary", authorize(["admin", "property_owner"]), getLedgerSummary);

// Portfolio Arrears — lifetime, across every active Agreement (dashboard spec, P0).
router.get("/arrears", authorize(["admin", "property_owner"]), getArrears);

// Payment Routes — nested under Agreement, mirroring agreementRoutes.js
router.post(
  "/tenant/:tenantId/agreement/:agreementId/payment",
  authorize(["admin", "property_owner"]),
  paymentValidationRules,
  validate,
  createPayment
);

// One lump sum, saved as one rent Payment per period
router.post(
  "/tenant/:tenantId/agreement/:agreementId/payments/bulk",
  authorize(["admin", "property_owner"]),
  bulkPaymentValidationRules,
  validate,
  createBulkPayment
);

router.get(
  "/tenant/:tenantId/agreement/:agreementId/payments",
  authorize(["admin", "property_owner"]),
  getPaymentsForAgreement
);

router.get(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId",
  authorize(["admin", "property_owner"]),
  getPayment
);

router.get(
  "/tenant/:tenantId/agreement/:agreementId/statement",
  authorize(["admin", "property_owner"]),
  getStatement
);

router.put(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId",
  authorize(["admin", "property_owner"]),
  paymentValidationRules,
  validate,
  updatePayment
);

router.delete(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId",
  authorize(["admin", "property_owner"]),
  deletePayment
);

// Payment receipts (proof of payment)
router.get(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipts",
  authorize(["admin", "property_owner"]),
  getReceipts
);

router.post(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipts",
  authorize(["admin", "property_owner"]),
  receiptsUpload,
  uploadReceipts
);

router.get(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipt/:fileId/view-url",
  authorize(["admin", "property_owner"]),
  getReceiptViewUrl
);

router.delete(
  "/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipt/:fileId",
  authorize(["admin", "property_owner"]),
  deleteReceipt
);

module.exports = router;
