/**
 * Thin zod wrapper: one schema per body, a stable 400 shape, and the parsed
 * value replaces `req.body` so route code never sees unvalidated input.
 */

export function validateBody(schema) {
  return function validate(req, res, next) {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      res.status(400).json({
        error: "VALIDATION_FAILED",
        issues: result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }
    req.body = result.data;
    next();
  };
}
