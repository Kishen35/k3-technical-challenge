import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { type OrgRole, SEEDED_USER_ID, type SqliteDatabase } from "./db.js";

export interface OrganisationSummary {
  id: string;
  name: string;
  role: OrgRole;
}

export interface CurrentUser {
  id: string;
  name: string;
  organisations: OrganisationSummary[];
}

export interface OrgAuthContext {
  userId: string;
  orgId: string;
  role: OrgRole;
}

const roleSchema = z.enum(["uploader", "viewer"]);

const orgParamsSchema = z.object({
  orgId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});

interface UserRow {
  id: string;
  name: string;
}

interface OrganisationRoleRow {
  id: string;
  name: string;
  role: string;
}

interface MembershipRow {
  role: string;
}

export function getCurrentUser(db: SqliteDatabase): CurrentUser | undefined {
  // Seeded auth stub: the server resolves the current user itself. Never read
  // identity, role or organisation scope from client headers/body/query.
  const user = db.prepare("SELECT id, name FROM users WHERE id = ?").get(SEEDED_USER_ID) as
    | UserRow
    | undefined;
  if (!user) {
    return undefined;
  }

  const rows = db
    .prepare(
      `SELECT o.id, o.name, m.role
       FROM memberships m
       JOIN organisations o ON o.id = m.organisation_id
       WHERE m.user_id = ?
       ORDER BY o.id ASC`,
    )
    .all(user.id) as OrganisationRoleRow[];

  const organisations: OrganisationSummary[] = [];
  for (const row of rows) {
    const parsedRole = roleSchema.safeParse(row.role);
    if (!parsedRole.success) {
      continue;
    }
    organisations.push({ id: row.id, name: row.name, role: parsedRole.data });
  }

  return { id: user.id, name: user.name, organisations };
}

export function requireOrgMembership(db: SqliteDatabase): RequestHandler {
  const findMembership = db.prepare(
    "SELECT role FROM memberships WHERE user_id = ? AND organisation_id = ?",
  );

  return (req: Request, res: Response, next: NextFunction) => {
    const parsedParams = orgParamsSchema.safeParse(req.params);
    if (!parsedParams.success) {
      res.status(400).json({ error: "Invalid organisation identifier." });
      return;
    }

    const parsedRole = (() => {
      const membership = findMembership.get(SEEDED_USER_ID, parsedParams.data.orgId) as
        | MembershipRow
        | undefined;
      if (!membership) {
        return undefined;
      }
      return roleSchema.safeParse(membership.role);
    })();

    if (!parsedRole?.success) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    res.locals.orgAuth = {
      userId: SEEDED_USER_ID,
      orgId: parsedParams.data.orgId,
      role: parsedRole.data,
    } satisfies OrgAuthContext;

    next();
  };
}

export function requireUploader(_req: Request, res: Response, next: NextFunction): void {
  const auth = getOrgAuth(res);
  if (auth.role !== "uploader") {
    res.status(403).json({ error: "Uploading requires the uploader role." });
    return;
  }
  next();
}

export function getOrgAuth(res: Response): OrgAuthContext {
  const auth = res.locals.orgAuth as OrgAuthContext | undefined;
  if (!auth) {
    throw new Error("Organisation authorisation context is missing");
  }
  return auth;
}
