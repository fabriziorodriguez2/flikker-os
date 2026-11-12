-- AlterEnum
ALTER TYPE "CommerceZoneKind" ADD VALUE 'NEIGHBORHOOD';

-- AlterTable
ALTER TABLE "commerce_delivery_zones" ADD COLUMN     "city_id" TEXT,
ADD COLUMN     "neighborhood_id" TEXT,
ALTER COLUMN "geometry" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "commerce_delivery_zones_store_id_neighborhood_id_idx" ON "commerce_delivery_zones"("store_id", "neighborhood_id");

