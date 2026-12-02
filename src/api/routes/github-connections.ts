import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Router, type Response, type Router as ExpressRouter } from "express";
import { env, allowedOrigins } from "../../config/env.js";
import { prisma } from "../../lib/prisma.js";
import { requireAuth } from "../middleware/auth.js";

export const githubConnectionsRouter: ExpressRouter = Router();
githubConnectionsRouter.use(requireAuth);
const stateCookie = "guilded_github_oauth_state";
const cookieOptions = { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: (env.NODE_ENV === "production" ? "none" : "lax") as "none" | "lax", path: "/api/v1/connections/github", maxAge: 10 * 60 * 1000 };

function isConfigured(response: Response): boolean {
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.GITHUB_REDIRECT_URI) return true;
  response.status(503).json({ error: { code: "GITHUB_OAUTH_NOT_CONFIGURED", message: "GitHub connections are not configured. Add the GitHub OAuth app settings to the backend environment." } });
  return false;
}

githubConnectionsRouter.get("/", async (request, response, next) => {
  try {
    const connection = await prisma.githubConnection.findUnique({ where: { userId: request.auth!.userId }, select: { login: true, avatarUrl: true, profileUrl: true, linkedAt: true, showOnProfile: true } });
    response.json({ connected: Boolean(connection), connection: connection ? { ...connection, linkedAt: connection.linkedAt.toISOString() } : null });
  } catch (error) { next(error); }
});

githubConnectionsRouter.get("/connect", (request, response) => {
  if (!isConfigured(response)) return;
  const state = randomBytes(32).toString("hex");
  response.cookie(stateCookie, state, cookieOptions);
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", env.GITHUB_CLIENT_ID!);
  url.searchParams.set("redirect_uri", env.GITHUB_REDIRECT_URI!);
  url.searchParams.set("scope", "read:user");
  url.searchParams.set("state", state);
  response.json({ url: url.toString() });
});

githubConnectionsRouter.get("/callback", async (request, response, next) => {
  try {
    if (!isConfigured(response)) return;
    const state = request.query.state;
    const savedState = request.cookies?.[stateCookie];
    response.clearCookie(stateCookie, { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: cookieOptions.sameSite, path: cookieOptions.path });
    if (typeof state !== "string" || typeof savedState !== "string" || state.length !== savedState.length || !timingSafeEqual(Buffer.from(state), Buffer.from(savedState))) {
      response.status(400).send("GitHub connection could not be verified. Return to Guilded and try again.");
      return;
    }
    if (typeof request.query.code !== "string" || !request.query.code) {
      response.status(400).send("GitHub did not approve the connection. Return to Guilded and try again.");
      return;
    }
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code: request.query.code, redirect_uri: env.GITHUB_REDIRECT_URI })
    });
    const token = await tokenResponse.json().catch(() => ({})) as { access_token?: string };
    if (!tokenResponse.ok || !token.access_token) {
      response.status(502).send("GitHub could not complete the connection. Return to Guilded and try again.");
      return;
    }
    const profileResponse = await fetch("https://api.github.com/user", {
      headers: { Authorization: "Bearer " + token.access_token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Guilded-Connections" }
    });
    const profile = await profileResponse.json().catch(() => ({})) as { id?: number; login?: string; avatar_url?: string; html_url?: string };
    if (!profileResponse.ok || typeof profile.id !== "number" || !profile.login || !profile.html_url) {
      response.status(502).send("GitHub returned an invalid profile. Return to Guilded and try again.");
      return;
    }
    await prisma.githubConnection.upsert({
      where: { userId: request.auth!.userId },
      create: { userId: request.auth!.userId, githubId: String(profile.id), login: profile.login, avatarUrl: profile.avatar_url ?? null, profileUrl: profile.html_url },
      update: { githubId: String(profile.id), login: profile.login, avatarUrl: profile.avatar_url ?? null, profileUrl: profile.html_url, linkedAt: new Date() }
    });
    const redirect = new URL(env.GITHUB_FRONTEND_URL || allowedOrigins[0] || "http://localhost:5173");
    redirect.searchParams.set("github", "connected");
    response.redirect(303, redirect.toString());
  } catch (error) { next(error); }
});

githubConnectionsRouter.patch("/", async (request, response, next) => {
  try {
    const parsed = z.object({ showOnProfile: z.boolean() }).strict().safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Choose whether to show GitHub on your profile." } });
      return;
    }
    const connection = await prisma.githubConnection.updateMany({
      where: { userId: request.auth!.userId },
      data: { showOnProfile: parsed.data.showOnProfile }
    });
    if (!connection.count) {
      response.status(404).json({ error: { code: "GITHUB_NOT_CONNECTED", message: "Connect GitHub first." } });
      return;
    }
    response.json({ showOnProfile: parsed.data.showOnProfile });
  } catch (error) { next(error); }
});

githubConnectionsRouter.delete("/", async (request, response, next) => {
  try {
    await prisma.githubConnection.deleteMany({ where: { userId: request.auth!.userId } });
    response.status(204).end();
  } catch (error) { next(error); }
});
