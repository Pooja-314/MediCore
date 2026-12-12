import { readdirSync, readFileSync } from "fs";
import path from "path";
import type { RoleName } from "@prisma/client";

export const ALL_ROLES: RoleName[] = ["ADMIN", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "PATIENT"];

export interface KnowledgeInput {
  slug: string;
  title: string;
  source: string;
  content: string;
  accessRoles: RoleName[];
}

/** Parses a Markdown file with a minimal YAML-like front matter block (slug, title, roles, source). */
export function parseMarkdownDoc(raw: string, fallbackSlug: string): KnowledgeInput {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const roles = (meta.roles ?? "").replace(/[[\]]/g, "").split(",").map((r) => r.trim().toUpperCase()).filter(Boolean);
  const bad = roles.filter((r) => !ALL_ROLES.includes(r as RoleName));
  if (bad.length) throw new Error(`Unknown role(s) in ${fallbackSlug}: ${bad.join(", ")}`);
  if (!roles.length) throw new Error(`${fallbackSlug}: front matter must list roles (deny by default)`);
  return {
    slug: meta.slug || fallbackSlug,
    title: meta.title || fallbackSlug,
    source: meta.source || `${fallbackSlug}.md`,
    content: (m ? m[2] : raw).trim(),
    accessRoles: roles as RoleName[],
  };
}

export function loadKnowledgeDir(dir: string): KnowledgeInput[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md")
    .sort()
    .map((f) => parseMarkdownDoc(readFileSync(path.join(dir, f), "utf8"), f.replace(/\.md$/, "")));
}
