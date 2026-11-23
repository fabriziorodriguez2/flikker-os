-- CreateTable
CREATE TABLE "commerce_buyer_auth_codes" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "flikker_account_id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_buyer_auth_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_buyer_auth_codes_code_hash_key" ON "commerce_buyer_auth_codes"("code_hash");

-- CreateIndex
CREATE INDEX "commerce_buyer_auth_codes_flikker_account_id_created_at_idx" ON "commerce_buyer_auth_codes"("flikker_account_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_buyer_auth_codes_store_id_created_at_idx" ON "commerce_buyer_auth_codes"("store_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_buyer_auth_codes_expires_at_idx" ON "commerce_buyer_auth_codes"("expires_at");

-- AddForeignKey
ALTER TABLE "commerce_buyer_auth_codes" ADD CONSTRAINT "commerce_buyer_auth_codes_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_buyer_auth_codes" ADD CONSTRAINT "commerce_buyer_auth_codes_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_buyer_auth_codes" ADD CONSTRAINT "commerce_buyer_auth_codes_flikker_account_id_fkey" FOREIGN KEY ("flikker_account_id") REFERENCES "flikker_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- C5.3 (a mano) — Hash SHA-256 en hex, challenge PKCE S256 (43 caracteres
-- base64url) y vida máxima de 60 segundos.
ALTER TABLE "commerce_buyer_auth_codes" ADD CONSTRAINT "commerce_buyer_auth_codes_shape_check" CHECK (
  "code_hash" ~ '^[0-9a-f]{64}$'
  AND "code_challenge" ~ '^[A-Za-z0-9_-]{43}$'
  AND "expires_at" > "created_at"
  AND "expires_at" <= "created_at" + INTERVAL '60 seconds'
);
