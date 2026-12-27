import { Router, type Response } from "express";
import { getEnv } from "../config/env.js";
import type { AppDatabase } from "../db/index.js";
import { SESSION_COOKIE_NAME, createRequireAuth } from "../middleware/auth.js";
import {
  LoginSchema,
  SignupSchema,
  loginUser,
  revokeToken,
  signupUser,
} from "../services/authService.js";
import { asyncHandler } from "../utils/errors.js";

function setSessionCookie(res: Response, token: string): void {
  const env = getEnv();
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
    maxAge: env.TOKEN_TTL_HOURS * 3600 * 1000,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
  });
}

/**
 * Authentication routes: signup (also aliased at /register), login, logout.
 */
export function createAuthRouter(db: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  const handleSignup = asyncHandler((req, res) => {
    const parsed = SignupSchema.parse(req.body);
    const result = signupUser(db, parsed);
    setSessionCookie(res, result.token);
    res.status(201).json(result);
  });

  router.post("/signup", handleSignup);
  router.post("/register", handleSignup);

  router.post(
    "/login",
    asyncHandler((req, res) => {
      const parsed = LoginSchema.parse(req.body);
      const result = loginUser(db, parsed);
      setSessionCookie(res, result.token);
      res.status(200).json(result);
    }),
  );

  router.post(
    "/logout",
    requireAuth,
    asyncHandler((req, res) => {
      if (req.tokenHash) {
        revokeToken(db, req.tokenHash);
      }
      clearSessionCookie(res);
      res.status(200).json({ message: "Logged out and token revoked." });
    }),
  );

  return router;
}
