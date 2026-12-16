import { DomainError } from "../domain/errors.js";

/**
 * Authentication and role checks (AGENT.md §13).
 *
 * Every route mounts exactly one of these. A hospital JWT is scoped to its own
 * hospitalId; the route uses `req.auth.hospitalId`, never a client-supplied id,
 * so hospital A cannot act for hospital B even if it guesses the path.
 */

export function bearerToken(req) {
  const header = req.headers?.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export function createAuth({ tokens, credentials }) {
  function authenticateAmbulance(req, _res, next) {
    try {
      const auth = tokens.verifyAmbulanceToken(bearerToken(req));
      if (!credentials.allowsVehicle(auth.vehicleReg)) {
        throw new DomainError(
          "UNAUTHORIZED",
          "This ambulance registration is not on the issued list",
        );
      }
      req.auth = auth;
      next();
    } catch (error) {
      next(error);
    }
  }

  function authenticateSession(requiredRole) {
    return function authenticate(req, _res, next) {
      try {
        const auth = tokens.verifySessionToken(bearerToken(req));
        if (requiredRole && auth.role !== requiredRole) {
          throw new DomainError(
            "FORBIDDEN_ROLE",
            requiredRole === "HOSPITAL"
              ? "This route is for hospital accounts"
              : "This route is for the admin account",
          );
        }
        req.auth = auth;
        next();
      } catch (error) {
        next(error);
      }
    };
  }

  function authenticateAny(req, _res, next) {
    try {
      const token = bearerToken(req);
      if (typeof token === "string" && token.startsWith("v1.")) {
        const auth = tokens.verifyAmbulanceToken(token);
        if (!credentials.allowsVehicle(auth.vehicleReg)) {
          throw new DomainError("UNAUTHORIZED");
        }
        req.auth = auth;
      } else {
        req.auth = tokens.verifySessionToken(token);
      }
      next();
    } catch (error) {
      next(error);
    }
  }

  return {
    requireAmbulance: authenticateAmbulance,
    requireHospital: authenticateSession("HOSPITAL"),
    requireAdmin: authenticateSession("ADMIN"),
    requireAny: authenticateAny,
  };
}
