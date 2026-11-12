-- CreateEnum
CREATE TYPE "CommerceStatus" AS ENUM ('DISABLED', 'SETUP_IN_PROGRESS', 'CONFIGURED_UNPUBLISHED', 'ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "CommerceZoneKind" AS ENUM ('RADIUS', 'POLYGON');

-- CreateTable
CREATE TABLE "commerce_stores" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "status" "CommerceStatus" NOT NULL DEFAULT 'DISABLED',
    "status_before_disable" "CommerceStatus",
    "setup_step" INTEGER NOT NULL DEFAULT 1,
    "intro_seen_at" TIMESTAMP(3),
    "enabled_at" TIMESTAMP(3),
    "disabled_at" TIMESTAMP(3),
    "configured_at" TIMESTAMP(3),
    "public_name" TEXT,
    "description" TEXT,
    "logo_url" TEXT,
    "cover_image_url" TEXT,
    "primary_color" TEXT,
    "secondary_color" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "branch_id" TEXT,
    "address_line" TEXT,
    "city" TEXT,
    "region" TEXT,
    "country" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "currency" TEXT,
    "timezone" TEXT,
    "subdomain" TEXT,
    "pickup_enabled" BOOLEAN NOT NULL DEFAULT false,
    "delivery_enabled" BOOLEAN NOT NULL DEFAULT false,
    "order_hours" JSONB,
    "pickup_hours" JSONB,
    "delivery_hours" JSONB,
    "closed_dates" JSONB,
    "prep_time_minutes" INTEGER,
    "scheduled_orders_enabled" BOOLEAN NOT NULL DEFAULT false,
    "min_order_amount" DECIMAL(12,2),
    "buyer_instructions" TEXT,
    "operational_contact" TEXT,
    "cancellation_policy" TEXT,
    "max_concurrent_orders" INTEGER,
    "payment_intent" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_stores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_delivery_zones" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CommerceZoneKind" NOT NULL,
    "center_lat" DOUBLE PRECISION,
    "center_lng" DOUBLE PRECISION,
    "radius_meters" INTEGER,
    "geometry" JSONB NOT NULL,
    "color" TEXT NOT NULL,
    "fee" DECIMAL(12,2) NOT NULL,
    "min_order_amount" DECIMAL(12,2),
    "eta_min_minutes" INTEGER,
    "eta_max_minutes" INTEGER,
    "free_shipping_from" DECIMAL(12,2),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_delivery_zones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_stores_business_id_key" ON "commerce_stores"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_stores_subdomain_key" ON "commerce_stores"("subdomain");

-- CreateIndex
CREATE INDEX "commerce_delivery_zones_business_id_idx" ON "commerce_delivery_zones"("business_id");

-- CreateIndex
CREATE INDEX "commerce_delivery_zones_store_id_archived_at_idx" ON "commerce_delivery_zones"("store_id", "archived_at");

-- AddForeignKey
ALTER TABLE "commerce_stores" ADD CONSTRAINT "commerce_stores_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_stores" ADD CONSTRAINT "commerce_stores_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_delivery_zones" ADD CONSTRAINT "commerce_delivery_zones_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_delivery_zones" ADD CONSTRAINT "commerce_delivery_zones_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

