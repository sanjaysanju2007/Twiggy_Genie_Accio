import type { NextFunction, Request, Response } from "express";
import type { AppDatabase } from "../db/index.js";
import { authenticateBearerToken } from "../services/authService.js";
import { AppError } from "../utils/errors.js";

export const SESSION_COOKIE_NAME = "tg_session";

function extractCookieToken(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === SESSION_COOKIE_NAME) {
      const val = part.slice(eqIndex + 1).trim();
      return val ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

/**
 * Extracts auth token from Authorization: Bearer header first, falling back to
 * the HttpOnly session cookie used by the React web app.
 */
export function extractRequestToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (match) return match[1];
  }
  return extractCookieToken(req);
}

/**
 * Express auth middleware enforcing a valid, unexpired, non-revoked token.
 */
export function createRequireAuth(db: AppDatabase) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const token = extractRequestToken(req);
      if (!token) {
        throw new AppError(
          401,
          "AUTH_REQUIRED",
          "Missing or malformed Authorization: Bearer <token> header or session cookie.",
        );
      }
      const { user, tokenHash } = authenticateBearerToken(db, token);
      req.user = user;
      req.tokenHash = tokenHash;
      req.rawToken = token;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Optional auth middleware for public browsing routes (restaurants/menus).
 */
export function createOptionalAuth(db: AppDatabase) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractRequestToken(req);
    if (!token) {
      next();
      return;
    }
    try {
      const { user, tokenHash } = authenticateBearerToken(db, token);
      req.user = user;
      req.tokenHash = tokenHash;
      req.rawToken = token;
    } catch {
      // Ignore invalid optional tokens on public browse endpoints.
    }
    next();
  };
}
