import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { api } from "./convex/_generated/api";
import type { Id } from "./convex/_generated/dataModel";
import { mintConvexToken } from "./src/lib/convex-auth";
import { authClient, authService, authSource } from "./src/lib/auth-service";

declare module "next-auth" {
  interface Session {
    convexUserId?: string;
    convexSessionId?: string;
  }
  interface User {
    credentialVersion?: number;
  }
}

export const googleSignInEnabled = Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60 },
  providers: [
    ...(googleSignInEnabled ? [Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
    })] : []),
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, request) {
        if (typeof credentials?.email !== "string" || typeof credentials?.password !== "string") {
          return null;
        }

        try {
          const source = authSource(request);
          if (!source) return null;
          const user = await (await authService()).action(api.auth.verifyUser, {
            email: credentials.email,
            password: credentials.password,
            source,
          });

          if (user) {
            return user;
          }
          return null;
        } catch {
          // Provider errors may contain request metadata; never log credentials.
          console.error("Authentication service unavailable");
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, account, profile }) {
      if (user && account) {
        if (account.provider === "google") {
          if (profile?.email_verified !== true || !profile.email || !account.providerAccountId) throw new Error("UNVERIFIED_GOOGLE_IDENTITY");
          const subject = `google:${account.providerAccountId}`;
          const convexToken = await mintConvexToken(subject, {
            email: profile.email,
            emailVerified: true,
            name: user.name,
            image: user.image,
          });
          const client = authClient(convexToken);
          const userId = await client.mutation(api.users.upsertGoogleUser, {});
          token.convexUserId = userId;
          token.convexSessionId = await client.mutation(api.users.openSession, { userId, credentialVersion: 0 });
          token.id = subject;
        } else if (account.provider === "credentials" && user.id && typeof user.credentialVersion === "number") {
          token.convexUserId = user.id;
          token.id = `credentials:${user.id}`;
          token.convexSessionId = await (await authService()).mutation(api.users.openSession, { userId: user.id as Id<"users">, credentialVersion: user.credentialVersion });
        } else {
          return null;
        }
        return token;
      }

      if (typeof token.id !== "string" || !/^(google|credentials):.+$/.test(token.id) || typeof token.convexUserId !== "string" || typeof token.convexSessionId !== "string") return null;
      try {
        const convexToken = await mintConvexToken(token.id, { userId: token.convexUserId, sessionId: token.convexSessionId });
        const client = authClient(convexToken);
        return await client.query(api.users.sessionActive, {}) ? token : null;
      } catch {
        console.error("Session validation unavailable");
        return null;
      }
    },
    async session({ session, token }) {
      if (session.user && typeof token.id === "string" && /^(google|credentials):.+$/.test(token.id) && typeof token.convexUserId === "string" && typeof token.convexSessionId === "string") {
        session.user.id = token.id as string;
        session.convexUserId = token.convexUserId;
        session.convexSessionId = token.convexSessionId;
      } else if (session.user) {
        session.user.id = "";
      }
      return session;
    },
  },
  events: {
    async signOut(message) {
      const token = "token" in message ? message.token : null;
      if (typeof token?.id !== "string" || typeof token.convexUserId !== "string" || typeof token.convexSessionId !== "string") return;
      try {
        await (await authService()).mutation(api.users.endSession, { subject: token.id, userId: token.convexUserId as Id<"users">, sessionId: token.convexSessionId as Id<"browserSessions"> });
      } catch {
        console.error("session_revocation_failed");
      }
    },
  },
  pages: {
    signIn: "/login",
  },
});
