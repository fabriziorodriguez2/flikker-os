import { Module } from '@nestjs/common';
import { CommerceModule } from '../commerce.module';
import {
  PublicStorefrontController,
  StorefrontPreviewController,
} from './storefront.controllers';
import { StorefrontService } from './storefront.service';
import { StorefrontCheckoutService } from './checkout.service';

/**
 * Tienda online (C2.4): API pública por subdominio y vista previa del
 * dueño. Módulo aparte para que la parte pública (con throttler) no se
 * mezcle con el panel de Commerce.
 */
@Module({
  imports: [CommerceModule],
  controllers: [PublicStorefrontController, StorefrontPreviewController],
  providers: [StorefrontService, StorefrontCheckoutService],
  // C3.3: el motor de pedidos reutiliza la misma cotización.
  exports: [StorefrontService, StorefrontCheckoutService],
})
export class StorefrontModule {}
