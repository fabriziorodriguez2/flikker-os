-- AlterTable
ALTER TABLE "commerce_products" ADD COLUMN     "has_variants" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "commerce_variant_axes" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_variant_axes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_product_variants" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "axis_values" JSONB NOT NULL DEFAULT '[]',
    "price" DECIMAL(12,2) NOT NULL,
    "sku" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sold_out_until" TIMESTAMP(3),
    "track_stock" BOOLEAN NOT NULL DEFAULT false,
    "stock_quantity" INTEGER,
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_modifier_groups" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "multiple" BOOLEAN NOT NULL DEFAULT false,
    "min_select" INTEGER NOT NULL DEFAULT 0,
    "max_select" INTEGER NOT NULL DEFAULT 1,
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_modifier_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_modifier_options" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "price_delta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sold_out_until" TIMESTAMP(3),
    "position" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_modifier_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_product_modifier_groups" (
    "product_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_product_modifier_groups_pkey" PRIMARY KEY ("product_id","group_id")
);

-- CreateIndex
CREATE INDEX "commerce_variant_axes_business_id_idx" ON "commerce_variant_axes"("business_id");

-- CreateIndex
CREATE INDEX "commerce_variant_axes_product_id_position_idx" ON "commerce_variant_axes"("product_id", "position");

-- CreateIndex
CREATE INDEX "commerce_product_variants_business_id_idx" ON "commerce_product_variants"("business_id");

-- CreateIndex
CREATE INDEX "commerce_product_variants_store_id_sku_idx" ON "commerce_product_variants"("store_id", "sku");

-- CreateIndex
CREATE INDEX "commerce_product_variants_product_id_position_idx" ON "commerce_product_variants"("product_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_product_variants_product_id_name_key_key" ON "commerce_product_variants"("product_id", "name_key");

-- CreateIndex
CREATE INDEX "commerce_modifier_groups_business_id_idx" ON "commerce_modifier_groups"("business_id");

-- CreateIndex
CREATE INDEX "commerce_modifier_groups_store_id_name_key_idx" ON "commerce_modifier_groups"("store_id", "name_key");

-- CreateIndex
CREATE INDEX "commerce_modifier_options_business_id_idx" ON "commerce_modifier_options"("business_id");

-- CreateIndex
CREATE INDEX "commerce_modifier_options_group_id_position_idx" ON "commerce_modifier_options"("group_id", "position");

-- CreateIndex
CREATE INDEX "commerce_product_modifier_groups_group_id_idx" ON "commerce_product_modifier_groups"("group_id");

-- CreateIndex
CREATE INDEX "commerce_product_modifier_groups_business_id_idx" ON "commerce_product_modifier_groups"("business_id");

-- AddForeignKey
ALTER TABLE "commerce_variant_axes" ADD CONSTRAINT "commerce_variant_axes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "commerce_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_product_variants" ADD CONSTRAINT "commerce_product_variants_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_product_variants" ADD CONSTRAINT "commerce_product_variants_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "commerce_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_modifier_groups" ADD CONSTRAINT "commerce_modifier_groups_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_modifier_groups" ADD CONSTRAINT "commerce_modifier_groups_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_modifier_options" ADD CONSTRAINT "commerce_modifier_options_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "commerce_modifier_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_product_modifier_groups" ADD CONSTRAINT "commerce_product_modifier_groups_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "commerce_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_product_modifier_groups" ADD CONSTRAINT "commerce_product_modifier_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "commerce_modifier_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

