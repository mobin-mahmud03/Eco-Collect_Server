import { Router } from "express";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { requireRole } from "../middleware/requireRole.js";

const router = Router();

/**
 * Returns the authenticated user's profile and role.
 */
router.get("/me", verifyJwt, (req, res) => {
  res.json({
    success: true,
    user: req.user,
  });
});

/**
 * Role-specific verification endpoints for Phase 1 RBAC testing.
 */
router.get("/customer/ping", verifyJwt, requireRole("CUSTOMER"), (req, res) => {
  res.json({
    success: true,
    message: "Customer access verified",
    role: req.user?.role,
  });
});

router.get("/operator/ping", verifyJwt, requireRole("OPERATOR"), (req, res) => {
  res.json({
    success: true,
    message: "Operator access verified",
    role: req.user?.role,
  });
});

router.get("/admin/ping", verifyJwt, requireRole("ADMIN"), (req, res) => {
  res.json({
    success: true,
    message: "Admin access verified",
    role: req.user?.role,
  });
});

export default router;
