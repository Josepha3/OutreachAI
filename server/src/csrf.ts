import type { RequestHandler } from "express";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Another site cannot add a custom header without a CORS preflight, and this API
 * allows no cross-origin requests. A second layer on top of SameSite cookies,
 * which treat every localhost port as the same site.
 */
export const requireCsrfHeader: RequestHandler = (req, res, next) => {
  if (SAFE.has(req.method) || req.get("X-OutreachAI-CSRF") === "1") return next();
  res.status(403).json({ error: "Request blocked" });
};
