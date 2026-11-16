-- AlterTable
ALTER TABLE "commerce_products" ADD COLUMN     "featured_position" INTEGER;

-- AlterTable
ALTER TABLE "commerce_stores" ADD COLUMN     "design_updated_at" TIMESTAMP(3),
ADD COLUMN     "design_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "theme_key" TEXT NOT NULL DEFAULT 'standard',
ADD COLUMN     "theme_settings" JSONB,
ADD COLUMN     "theme_version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "commerce_theme_grants" (
    "id" TEXT NOT NULL,
    "theme_key" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "granted_by_id" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "commerce_theme_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commerce_theme_grants_business_id_idx" ON "commerce_theme_grants"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_theme_grants_theme_key_business_id_key" ON "commerce_theme_grants"("theme_key", "business_id");

-- CreateIndex
CREATE INDEX "commerce_products_store_id_featured_position_idx" ON "commerce_products"("store_id", "featured_position");

-- AddForeignKey
ALTER TABLE "commerce_theme_grants" ADD CONSTRAINT "commerce_theme_grants_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
