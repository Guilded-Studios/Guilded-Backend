import { randomBytes } from "node:crypto";
import { Router, type Router as ExpressRouter } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth } from "../middleware/auth.js";
export const serversRouter: ExpressRouter = Router();
serversRouter.use(requireAuth);
const serverParams = z.object({ serverId: z.string().min(1) });
async function membership(serverId: string, userId: string) {
  return prisma.serverMember.findUnique({ where: { serverId_userId: { serverId, userId } } });
}
function canManage(role: string) { return role === "OWNER" || role === "ADMIN"; }

serversRouter.get("/", async (request, response, next) => {
  try {
    const servers = await prisma.server.findMany({
      where: { members: { some: { userId: request.auth!.userId } } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true, name: true, description: true, iconUrl: true, bannerUrl: true, ownerId: true, createdAt: true,
        _count: { select: { members: true, channels: true } }
      }
    });
    response.json({ servers });
  } catch (error) { next(error); }
});

serversRouter.post("/", async (request, response, next) => {
  try {
    const parsed = z.object({
      name: z.string().trim().min(2).max(64),
      description: z.string().trim().max(500).optional()
    }).strict().safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Server name must be 2–64 characters", details: parsed.error.flatten().fieldErrors } });
      return;
    }
    const server = await prisma.$transaction(async (tx) => {
      const created = await tx.server.create({
        data: {
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          inviteCode: randomBytes(9).toString("base64url"),
          ownerId: request.auth!.userId
        }
      });
      await tx.serverMember.create({ data: { serverId: created.id, userId: request.auth!.userId, role: "OWNER" } });
      return { ...created, channels: [] };
    });
    response.status(201).json({ server });
  } catch (error) { next(error); }
});

serversRouter.post("/join", async (request, response, next) => {
  try {
    const parsed = z.object({ inviteCode: z.string().trim().min(6).max(64) }).safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "A valid invite code is required" } });
      return;
    }
    const server = await prisma.server.findUnique({ where: { inviteCode: parsed.data.inviteCode } });
    if (!server) {
      response.status(404).json({ error: { code: "INVITE_NOT_FOUND", message: "That invite is invalid or expired" } });
      return;
    }
    const latestBan = await prisma.moderationRecord.findFirst({
      where: { serverId: server.id, targetUserId: request.auth!.userId, action: { in: ["BAN", "UNBAN"] } },
      orderBy: { createdAt: "desc" }
    });
    if (latestBan?.action === "BAN" && (!latestBan.expiresAt || latestBan.expiresAt > new Date())) {
      response.status(403).json({ error: { code: "SERVER_BANNED", message: "You are banned from this server." } });
      return;
    }
    await prisma.serverMember.upsert({
      where: { serverId_userId: { serverId: server.id, userId: request.auth!.userId } },
      create: { serverId: server.id, userId: request.auth!.userId, role: "MEMBER" },
      update: {}
    });
    response.json({ server: { id: server.id, name: server.name, description: server.description } });
  } catch (error) { next(error); }
});

serversRouter.get("/invites/:inviteCode", async (request, response, next) => {
  try {
    const inviteCode = z.string().trim().min(6).max(64).safeParse(request.params.inviteCode);
    if (!inviteCode.success) return response.status(404).json({ error: { code: "INVITE_NOT_FOUND", message: "Invite not found" } });
    const server = await prisma.server.findUnique({ where: { inviteCode: inviteCode.data }, select: { id: true, name: true, description: true, _count: { select: { members: true } } } });
    if (!server) return response.status(404).json({ error: { code: "INVITE_NOT_FOUND", message: "Invite not found" } });
    response.json({ server });
  } catch (error) { next(error); }
});

serversRouter.get("/:serverId/members", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    if (!params.success) {
      response.status(400).json({ error: { code: "INVALID_SERVER_ID", message: "Invalid server ID" } });
      return;
    }
    if (!await membership(params.data.serverId, request.auth!.userId)) {
      response.status(404).json({ error: { code: "SERVER_NOT_FOUND", message: "Server not found" } });
      return;
    }
    const members = await prisma.serverMember.findMany({
      where: { serverId: params.data.serverId },
      orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
      select: {
        id: true,
        role: true,
        roleId: true,
        joinedAt: true,
        customRole: { select: { id: true, name: true, color: true } },
        user: { select: { id: true, username: true, tag: true, displayName: true, bio: true, pronouns: true, customStatus: true, avatarUrl: true, bannerUrl: true, createdAt: true, isStaff: true, isEarlySupporter: true, email: true, githubConnection: { select: { login: true, avatarUrl: true, profileUrl: true, showOnProfile: true } } } }
      }
    });
    response.json({ members: members.map(member => { const { email, githubConnection, ...publicUser } = member.user; return { ...member, user: { ...publicUser, connections: githubConnection?.showOnProfile ? [{ provider: "GitHub", username: githubConnection.login, avatarUrl: githubConnection.avatarUrl, profileUrl: githubConnection.profileUrl }] : [], isFounder: member.user.id === process.env.GUILDED_OWNER_USER_ID || member.user.email.toLowerCase() === process.env.GUILDED_OWNER_EMAIL?.toLowerCase() } }; }) });
  } catch (error) { next(error); }
});

serversRouter.get("/:serverId", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    if (!params.success) { response.status(400).json({ error: { code: "INVALID_SERVER_ID", message: "Invalid server ID" } }); return; }
    if (!await membership(params.data.serverId, request.auth!.userId)) {
      response.status(404).json({ error: { code: "SERVER_NOT_FOUND", message: "Server not found" } });
      return;
    }
    const server = await prisma.server.findUnique({
      where: { id: params.data.serverId },
      select: {
        id: true, name: true, description: true, iconUrl: true, bannerUrl: true, ownerId: true, inviteCode: true, createdAt: true,
        channels: { orderBy: { position: "asc" }, select: { id: true, name: true, type: true, position: true, categoryId: true } },
        _count: { select: { members: true } }
      }
    });
    response.json({ server });
  } catch (error) { next(error); }
});

serversRouter.post("/:serverId/invite-code", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    if (!params.success) {
      response.status(400).json({ error: { code: "INVALID_SERVER_ID", message: "Invalid server ID" } });
      return;
    }
    const member = await membership(params.data.serverId, request.auth!.userId);
    if (!member || !canManage(member.role)) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "Only server owners and admins can reset the invite code" } });
      return;
    }
    const inviteCode = randomBytes(9).toString("base64url");
    const server = await prisma.$transaction(async (tx) => {
      const updated = await tx.server.update({
        where: { id: params.data.serverId },
        data: { inviteCode },
        select: { id: true, inviteCode: true }
      });
      await tx.auditLog.create({
        data: {
          serverId: params.data.serverId,
          actorId: request.auth!.userId,
          action: "INVITE_CODE_RESET",
          targetId: params.data.serverId
        }
      });
      return updated;
    });
    response.json({ server });
  } catch (error) { next(error); }
});

serversRouter.patch("/:serverId", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    const parsed = z.object({
      name: z.string().trim().min(2).max(64).optional(),
      description: z.string().trim().max(500).nullable().optional(),
      iconUrl: z.string().trim().url().max(2048).nullable().optional(),
      bannerUrl: z.string().trim().url().max(2048).nullable().optional()
    }).strict().safeParse(request.body);
    if (!params.success || !parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Provide a valid server update" } });
      return;
    }
    const member = await membership(params.data.serverId, request.auth!.userId);
    if (!member || !canManage(member.role)) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "You cannot manage this server" } });
      return;
    }
    const server = await prisma.server.update({ where: { id: params.data.serverId }, data: parsed.data });
    response.json({ server });
  } catch (error) { next(error); }
});

serversRouter.post("/:serverId/transfer-ownership", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    const body = z.object({ userId: z.string().min(1).max(128) }).strict().safeParse(request.body);
    if (!params.success || !body.success) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "A valid member user ID is required" } });
      return;
    }
    if (body.data.userId === request.auth!.userId) {
      response.status(400).json({ error: { code: "INVALID_TRANSFER_TARGET", message: "You already own this server" } });
      return;
    }
    const result = await prisma.$transaction(async (tx) => {
      const server = await tx.server.findUnique({ where: { id: params.data.serverId }, select: { id: true, ownerId: true } });
      if (!server || server.ownerId !== request.auth!.userId) return { status: 403 as const };
      const target = await tx.serverMember.findUnique({
        where: { serverId_userId: { serverId: server.id, userId: body.data.userId } },
        select: { id: true }
      });
      if (!target) return { status: 404 as const };
      await tx.server.update({ where: { id: server.id }, data: { ownerId: body.data.userId } });
      await tx.serverMember.update({
        where: { serverId_userId: { serverId: server.id, userId: request.auth!.userId } },
        data: { role: "ADMIN" }
      });
      await tx.serverMember.update({
        where: { serverId_userId: { serverId: server.id, userId: body.data.userId } },
        data: { role: "OWNER", roleId: null }
      });
      await tx.auditLog.create({
        data: { serverId: server.id, actorId: request.auth!.userId, action: "SERVER_OWNERSHIP_TRANSFERRED", targetId: body.data.userId }
      });
      return { status: 200 as const };
    });
    if (result.status === 403) {
      response.status(403).json({ error: { code: "OWNER_ONLY", message: "Only the current server owner can transfer ownership" } });
      return;
    }
    if (result.status === 404) {
      response.status(404).json({ error: { code: "MEMBER_NOT_FOUND", message: "The new owner must already be a server member" } });
      return;
    }
    response.json({ ok: true, ownerId: body.data.userId });
  } catch (error) { next(error); }
});

serversRouter.delete("/:serverId", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    if (!params.success) {
      response.status(400).json({ error: { code: "INVALID_SERVER_ID", message: "Invalid server ID" } });
      return;
    }
    const server = await prisma.server.findUnique({ where: { id: params.data.serverId }, select: { id: true, ownerId: true } });
    if (!server) {
      response.status(404).json({ error: { code: "SERVER_NOT_FOUND", message: "Server not found" } });
      return;
    }
    if (server.ownerId !== request.auth!.userId) {
      response.status(403).json({ error: { code: "OWNER_ONLY", message: "Only the server owner can delete this server" } });
      return;
    }
    await prisma.server.delete({ where: { id: server.id } });
    response.status(204).end();
  } catch (error) { next(error); }
});

serversRouter.post("/:serverId/leave", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    if (!params.success) { response.status(400).json({ error: { code: "INVALID_SERVER_ID", message: "Invalid server ID" } }); return; }
    const member = await membership(params.data.serverId, request.auth!.userId);
    if (!member) { response.status(404).json({ error: { code: "SERVER_NOT_FOUND", message: "Server not found" } }); return; }
    if (member.role === "OWNER") {
      response.status(409).json({ error: { code: "OWNER_CANNOT_LEAVE", message: "Transfer ownership or delete the server before leaving" } });
      return;
    }
    await prisma.serverMember.delete({ where: { id: member.id } });
    response.status(204).end();
  } catch (error) { next(error); }
});

serversRouter.delete("/:serverId/channels/:channelId", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    if (!params.success) { response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid server or channel" } }); return; }
    const member = await membership(params.data.serverId, request.auth!.userId);
    if (!member || !canManage(member.role)) { response.status(403).json({ error: { code: "FORBIDDEN", message: "You cannot delete channels in this server" } }); return; }
    const channel = await prisma.channel.findFirst({ where: { id: request.params.channelId, serverId: params.data.serverId }, select: { id: true } });
    if (!channel) { response.status(404).json({ error: { code: "NOT_FOUND", message: "Channel not found" } }); return; }
    await prisma.channel.delete({ where: { id: channel.id } });
    await prisma.auditLog.create({ data: { serverId: params.data.serverId, actorId: request.auth!.userId, action: "CHANNEL_DELETED", targetId: channel.id } });
    response.status(204).end();
  } catch (error) { next(error); }
});

serversRouter.post("/:serverId/channels", async (request, response, next) => {
  try {
    const params = serverParams.safeParse(request.params);
    const parsed = z.object({
      name: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
      type: z.enum(["TEXT", "ANNOUNCEMENT"]).default("TEXT")
    }).strict().safeParse(request.body);
    if (!params.success || !parsed.success) {
      response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Provide a valid channel name and type" } });
      return;
    }
    const member = await membership(params.data.serverId, request.auth!.userId);
    if (!member || !canManage(member.role)) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "You cannot create channels in this server" } });
      return;
    }
    const position = await prisma.channel.count({ where: { serverId: params.data.serverId } });
    const channel = await prisma.channel.create({
      data: { serverId: params.data.serverId, name: parsed.data.name.toLowerCase(), type: parsed.data.type, position }
    });
    response.status(201).json({ channel });
  } catch (error) { next(error); }
});
