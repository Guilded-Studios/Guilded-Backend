CREATE TABLE "GithubConnection" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "githubId" TEXT NOT NULL,
  "login" TEXT NOT NULL,
  "avatarUrl" VARCHAR(2048),
  "profileUrl" VARCHAR(2048) NOT NULL,
  "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GithubConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GithubConnection_userId_key" ON "GithubConnection"("userId");
CREATE UNIQUE INDEX "GithubConnection_githubId_key" ON "GithubConnection"("githubId");
ALTER TABLE "GithubConnection" ADD CONSTRAINT "GithubConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
