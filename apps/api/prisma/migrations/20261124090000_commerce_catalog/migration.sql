-- CreateEnum
CREATE TYPE "CommerceProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED');

-- AlterEnum
ALTER TYPE "CommerceMediaOwnerType" ADD VALUE 'CATEGORY';

-- CreateTable
CREATE TABLE "commerce_categories" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_products" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "category_id" TEXT,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "price" DECIMAL(12,2) NOT NULL,
    "compare_at_price" DECIMAL(12,2),
    "currency" TEXT NOT NULL,
    "status" "CommerceProductStatus" NOT NULL DEFAULT 'DRAFT',
    "status_before_archive" "CommerceProductStatus",
    "sold_out_until" TIMESTAMP(3),
    "track_stock" BOOLEAN NOT NULL DEFAULT false,
    "stock_quantity" INTEGER,
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "first_activated_at" TIMESTAMP(3),
    "archived_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_products_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commerce_categories_business_id_idx" ON "commerce_categories"("business_id");

-- CreateIndex
CREATE INDEX "commerce_categories_store_id_archived_at_position_idx" ON "commerce_categories"("store_id", "archived_at", "position");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_categories_store_id_slug_key" ON "commerce_categories"("store_id", "slug");

-- CreateIndex
CREATE INDEX "commerce_products_business_id_idx" ON "commerce_products"("business_id");

-- CreateIndex
CREATE INDEX "commerce_products_store_id_status_position_idx" ON "commerce_products"("store_id", "status", "position");

-- CreateIndex
CREATE INDEX "commerce_products_category_id_idx" ON "commerce_products"("category_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_products_store_id_slug_key" ON "commerce_products"("store_id", "slug");

-- AddForeignKey
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_categories" ADD CONSTRAINT "commerce_categories_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_products" ADD CONSTRAINT "commerce_products_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "commerce_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

