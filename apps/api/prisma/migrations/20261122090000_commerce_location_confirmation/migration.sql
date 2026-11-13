-- AlterTable
ALTER TABLE "commerce_stores" ADD COLUMN     "location_confirmed_at" TIMESTAMP(3);


-- Las tiendas que ya tenían pin lo ubicaron a mano o lo confirmaron: no se
-- les pide confirmar de nuevo.
UPDATE "commerce_stores" SET "location_confirmed_at" = "updated_at" WHERE "latitude" IS NOT NULL AND "longitude" IS NOT NULL;
