import type { PublicUser } from "../services/authService.js";

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
      tokenHash?: string;
      rawToken?: string;
    }
  }
}

export {};
