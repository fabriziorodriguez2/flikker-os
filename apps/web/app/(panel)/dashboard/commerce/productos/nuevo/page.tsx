import CatalogPage from "../../_catalogo/catalog-page";
import ProductEditor from "../product-editor";

/** Alta rápida: con nombre y precio alcanza. */
export default function NewProductPage() {
  return (
    <CatalogPage>
      <ProductEditor id={null} />
    </CatalogPage>
  );
}
