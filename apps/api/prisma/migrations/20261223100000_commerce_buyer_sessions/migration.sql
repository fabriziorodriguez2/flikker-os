-- AlterTable
ALTER TABLE "flikker_account_verifications" ADD COLUMN     "store_id" TEXT;

-- CreateTable
CREATE TABLE "commerce_buyer_sessions" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "flikker_account_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_agent" TEXT,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "revoke_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_buyer_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_buyer_sessions_token_hash_key" ON "commerce_buyer_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "commerce_buyer_sessions_store_id_flikker_account_id_idx" ON "commerce_buyer_sessions"("store_id", "flikker_account_id");

-- CreateIndex
CREATE INDEX "commerce_buyer_sessions_flikker_account_id_idx" ON "commerce_buyer_sessions"("flikker_account_id");

-- CreateIndex
CREATE INDEX "commerce_buyer_sessions_expires_at_idx" ON "commerce_buyer_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "flikker_account_verifications_store_id_created_at_idx" ON "flikker_account_verifications"("store_id", "created_at");

-- AddForeignKey
ALTER TABLE "commerce_buyer_sessions" ADD CONSTRAINT "commerce_buyer_sessions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_buyer_sessions" ADD CONSTRAINT "commerce_buyer_sessions_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_buyer_sessions" ADD CONSTRAINT "commerce_buyer_sessions_flikker_account_id_fkey" FOREIGN KEY ("flikker_account_id") REFERENCES "flikker_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- C5.2 (a mano) — Un hash SHA-256 en hex y una expiración posterior a la creación.
ALTER TABLE "commerce_buyer_sessions" ADD CONSTRAINT "commerce_buyer_sessions_shape_check" CHECK (
  "token_hash" ~ '^[0-9a-f]{64}$' AND "expires_at" > "created_at"
);
