-- CreateTable
CREATE TABLE "accessToken" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "channels" TEXT[] NOT NULL DEFAULT ARRAY['api', 'mcp']::TEXT[],
    "actions" TEXT[] NOT NULL DEFAULT ARRAY['read', 'create', 'update']::TEXT[],
    "readTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "writeTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMPTZ(6),
    "lastUsedAt" TIMESTAMPTZ(6),
    "revokedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accessToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accessToken_tokenHash_key" ON "accessToken"("tokenHash");

-- CreateIndex
CREATE INDEX "accessToken_userId_idx" ON "accessToken"("userId");

-- AddForeignKey
ALTER TABLE "accessToken" ADD CONSTRAINT "accessToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
