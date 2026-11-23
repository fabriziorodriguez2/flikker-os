import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { STORE_NOT_AVAILABLE } from './storefront.service';
import { publicCartEnabled } from './storefront-views';

/**
 * Rutas públicas de compra (checkout y pedidos): mientras el carrito público
 * esté apagado responden 404 ANTES de validar el cuerpo. Así un cuerpo
 * inválido no delata que la ruta existe (sería 400) y la respuesta es la
 * misma que la de una tienda inexistente.
 */
@Injectable()
export class PublicCartEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (!publicCartEnabled()) throw new NotFoundException(STORE_NOT_AVAILABLE);
    return true;
  }
}
