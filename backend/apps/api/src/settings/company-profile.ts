import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { can, type AuthUser } from "../auth/auth.types";
import type { PrismaService } from "../common/prisma.service";

const limits = { companyName: 160, address: 1000, phone: 80, mobile: 80, whatsapp: 80, email: 254, website: 500, ntn: 100, strn: 100, iataInfo: 500, country: 100, footer: 500, terms: 4000 } as const;
type Field = keyof typeof limits;
const select = { id: true, updatedAt: true, companyName: true, address: true, phone: true, mobile: true, whatsapp: true, email: true, website: true, ntn: true, strn: true, iataInfo: true, country: true, footer: true, terms: true } as const;
function authorize(user: AuthUser) { if (!can(user, "settings.manage")) throw new ForbiddenException(); }

export function parseCompanyProfile(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Invalid company profile");
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some(key => !["id", "version", "changes"].includes(key)) || typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(body.id) || typeof body.version !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.version) || !Number.isFinite(Date.parse(body.version)) || new Date(body.version).toISOString() !== body.version) throw new BadRequestException("Reload the company profile before saving");
  if (!body.changes || typeof body.changes !== "object" || Array.isArray(body.changes)) throw new BadRequestException("Invalid profile changes");
  const entries = Object.entries(body.changes);
  if (!entries.length || entries.some(([key]) => !Object.hasOwn(limits, key))) throw new BadRequestException("Use only company profile fields");
  const changes: Partial<Record<Field, string | null>> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey as Field;
    if (rawValue !== null && typeof rawValue !== "string") throw new BadRequestException(`Invalid ${key}`);
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (["companyName", "country"].includes(key) && !value) throw new BadRequestException(`${key === "companyName" ? "Company name" : "Country"} is required`);
    if (value.length > limits[key] || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (!["address", "footer", "terms", "iataInfo"].includes(key) && /[\r\n\t]/.test(value))) throw new BadRequestException(`Invalid ${key}`);
    if (key === "email" && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new BadRequestException("Enter a valid company email");
    if (key === "website" && value) {
      let url: URL; try { url = new URL(value); } catch { throw new BadRequestException("Use a complete HTTP or HTTPS website address"); }
      if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password) throw new BadRequestException("Use an HTTP or HTTPS website without credentials");
    }
    changes[key] = value || null;
  }
  return { id: body.id, version: new Date(body.version), changes };
}

async function singleton(db: Pick<PrismaService, "companySettings">) {
  const rows = await db.companySettings.findMany({ select, orderBy: { id: "asc" }, take: 2 });
  if (!rows.length) throw new NotFoundException("Company settings must be initialized before editing the profile");
  if (rows.length !== 1) throw new ConflictException("Multiple company settings require administrator review");
  return rows[0];
}

export async function readCompanyProfile(db: PrismaService, user: AuthUser) {
  authorize(user);
  return singleton(db);
}

export async function saveCompanyProfile(db: PrismaService, user: AuthUser, raw: unknown) {
  authorize(user);
  const input = parseCompanyProfile(raw);
  try {
    return await db.$transaction(async tx => {
      const before = await singleton(tx as never);
      if (before.id !== input.id || before.updatedAt.getTime() !== input.version.getTime()) throw new ConflictException("Company profile changed. Reload and review your edits before saving");
      const changed = Object.fromEntries(Object.entries(input.changes).filter(([key, value]) => before[key as Field] !== value));
      if (!Object.keys(changed).length) return before;
      const updatedAt = new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1));
      const result = await tx.companySettings.updateMany({ where: { id: before.id, updatedAt: input.version }, data: { ...changed, updatedAt } as Prisma.CompanySettingsUpdateManyMutationInput });
      if (result.count !== 1) throw new ConflictException("Company profile changed. Reload before saving");
      const after = { ...before, ...changed, updatedAt };
      await tx.auditLog.create({ data: { userId: user.id, action: "UPDATE_COMPANY_PROFILE", entity: "CompanySettings", entityId: before.id, before: JSON.parse(JSON.stringify(before)), after: JSON.parse(JSON.stringify(after)) } });
      return after;
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") throw new ConflictException("Company profile changed. Reload before saving");
    throw error;
  }
}
