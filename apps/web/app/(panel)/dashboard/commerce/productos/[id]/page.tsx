import { notFound } from "next/navigation";
import CatalogPage from "../../_catalogo/catalog-page";
import ProductEditor from "../product-editor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Edición de un producto (el backend decide si es de este negocio). */
export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return (
    <CatalogPage>
      <ProductEditor key={id} id={id} />
    </CatalogPage>
  );
}
