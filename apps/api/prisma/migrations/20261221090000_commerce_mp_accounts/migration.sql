-- Flikker Commerce C4.1 — cuentas de Mercado Pago de cada comercio (OAuth) y
-- referencias de cobro online preparadas para C4.2. Aditiva: tablas nuevas y
-- columnas opcionales; no toca datos existentes.
-- CreateEnum
CREATE TYPE "CommerceMpEnvironment" AS ENUM ('TEST', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "CommerceMpConnectionStatus" AS ENUM ('CONNECTED', 'EXPIRED', 'REAUTH_REQUIRED', 'DISCONNECTED');

-- AlterTable
ALTER TABLE "commerce_payments" ADD COLUMN     "connection_id" TEXT,
ADD COLUMN     "environment" "CommerceMpEnvironment",
ADD COLUMN     "external_reference" TEXT,
ADD COLUMN     "idempotency_key" TEXT,
ADD COLUMN     "provider_checkout_id" TEXT;

-- CreateTable
CREATE TABLE "commerce_mp_connections" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "environment" "CommerceMpEnvironment" NOT NULL,
    "status" "CommerceMpConnectionStatus" NOT NULL,
    "mp_user_id" TEXT,
    "nickname" TEXT,
    "site_id" TEXT,
    "email_masked" TEXT,
    "live_mode" BOOLEAN NOT NULL DEFAULT false,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "public_key" TEXT,
    "access_token_enc" TEXT,
    "refresh_token_enc" TEXT,
    "enc_key_id" TEXT,
    "access_token_expires_at" TIMESTAMP(3),
    "last_refreshed_at" TIMESTAMP(3),
    "refresh_lease_until" TIMESTAMP(3),
    "refresh_failures" INTEGER NOT NULL DEFAULT 0,
    "credential_version" INTEGER NOT NULL DEFAULT 0,
    "capabilities" JSONB,
    "last_error_code" TEXT,
    "last_error_at" TIMESTAMP(3),
    "connected_at" TIMESTAMP(3),
    "connected_by_id" TEXT,
    "disconnected_at" TIMESTAMP(3),
    "disconnected_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_mp_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_mp_oauth_states" (
    "id" TEXT NOT NULL,
    "state_hash" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "environment" "CommerceMpEnvironment" NOT NULL,
    "code_verifier_enc" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "result" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_mp_oauth_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commerce_mp_connections_status_access_token_expires_at_idx" ON "commerce_mp_connections"("status", "access_token_expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_mp_connections_business_id_environment_key" ON "commerce_mp_connections"("business_id", "environment");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_mp_oauth_states_state_hash_key" ON "commerce_mp_oauth_states"("state_hash");

-- CreateIndex
CREATE INDEX "commerce_mp_oauth_states_business_id_created_at_idx" ON "commerce_mp_oauth_states"("business_id", "created_at");

-- CreateIndex
CREATE INDEX "commerce_mp_oauth_states_expires_at_idx" ON "commerce_mp_oauth_states"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payments_idempotency_key_key" ON "commerce_payments"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payments_provider_provider_checkout_id_key" ON "commerce_payments"("provider", "provider_checkout_id");

-- AddForeignKey
ALTER TABLE "commerce_mp_connections" ADD CONSTRAINT "commerce_mp_connections_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Una cuenta de Mercado Pago (por entorno) solo puede estar vinculada y activa
-- en un negocio a la vez: evita asociarla por error a otro comercio.
CREATE UNIQUE INDEX "commerce_mp_connections_active_account_key"
  ON "commerce_mp_connections"("environment", "mp_user_id")
  WHERE "status" <> 'DISCONNECTED' AND "mp_user_id" IS NOT NULL;

-- Conectada => hay credenciales y cuenta; desconectada => no queda ningún token.
ALTER TABLE "commerce_mp_connections" ADD CONSTRAINT "commerce_mp_connections_tokens_check" CHECK (
  ("status" = 'DISCONNECTED' AND "access_token_enc" IS NULL AND "refresh_token_enc" IS NULL)
  OR ("status" = 'CONNECTED' AND "access_token_enc" IS NOT NULL AND "mp_user_id" IS NOT NULL AND "enc_key_id" IS NOT NULL)
  OR ("status" IN ('EXPIRED', 'REAUTH_REQUIRED') AND "mp_user_id" IS NOT NULL)
);

-- Un cobro de Mercado Pago siempre sabe qué cuenta y qué entorno lo cobra.
ALTER TABLE "commerce_payments" ADD CONSTRAINT "commerce_payments_mp_account_check" CHECK (
  "provider" <> 'MERCADOPAGO' OR ("connection_id" IS NOT NULL AND "environment" IS NOT NULL)
);
