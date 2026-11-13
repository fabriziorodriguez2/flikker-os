-- CreateEnum
CREATE TYPE "CommerceMediaStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'READY', 'REJECTED');

-- CreateEnum
CREATE TYPE "CommerceMediaOwnerType" AS ENUM ('PRODUCT', 'STORE_LOGO', 'STORE_COVER');

-- CreateTable
CREATE TABLE "commerce_media" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "status" "CommerceMediaStatus" NOT NULL DEFAULT 'UPLOADING',
    "owner_type" "CommerceMediaOwnerType",
    "owner_id" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "quarantine_path" TEXT NOT NULL,
    "declared_content_type" TEXT NOT NULL,
    "declared_bytes" INTEGER NOT NULL,
    "upload_expires_at" TIMESTAMP(3) NOT NULL,
    "mime_type" TEXT,
    "original_bytes" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "checksum" TEXT,
    "renditions" JSONB,
    "stored_bytes" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "processing_attempts" INTEGER NOT NULL DEFAULT 0,
    "alt" TEXT,
    "archived_at" TIMESTAMP(3),
    "purge_after" TIMESTAMP(3),
    "purged_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commerce_media_business_id_status_idx" ON "commerce_media"("business_id", "status");

-- CreateIndex
CREATE INDEX "commerce_media_owner_type_owner_id_archived_at_idx" ON "commerce_media"("owner_type", "owner_id", "archived_at");

-- CreateIndex
CREATE INDEX "commerce_media_status_upload_expires_at_idx" ON "commerce_media"("status", "upload_expires_at");

-- CreateIndex
CREATE INDEX "commerce_media_purge_after_idx" ON "commerce_media"("purge_after");

-- AddForeignKey
ALTER TABLE "commerce_media" ADD CONSTRAINT "commerce_media_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_media" ADD CONSTRAINT "commerce_media_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "commerce_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

