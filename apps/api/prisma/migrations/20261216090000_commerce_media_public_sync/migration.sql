-- AlterTable
ALTER TABLE "commerce_media" ADD COLUMN     "public_sync_pending_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "commerce_media_public_sync_pending_at_idx" ON "commerce_media"("public_sync_pending_at");

-- CreateIndex
CREATE INDEX "commerce_media_business_id_published_at_idx" ON "commerce_media"("business_id", "published_at");
