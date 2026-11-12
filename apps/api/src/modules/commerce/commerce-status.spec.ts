import { CommerceStatus } from '@prisma/client';
import {
  isModuleEnabled,
  isPublished,
  publicationBlockers,
  statusOnDisable,
  statusOnEnable,
} from './commerce-status';

const S = CommerceStatus;

describe('Commerce — reglas de estado', () => {
  it('activar por primera vez arranca la configuración', () => {
    expect(
      statusOnEnable({ status: S.DISABLED, statusBeforeDisable: null }),
    ).toBe(S.SETUP_IN_PROGRESS);
  });

  it('reactivar retoma donde quedó, sin reiniciar', () => {
    expect(
      statusOnEnable({
        status: S.DISABLED,
        statusBeforeDisable: S.SETUP_IN_PROGRESS,
      }),
    ).toBe(S.SETUP_IN_PROGRESS);
    expect(
      statusOnEnable({
        status: S.DISABLED,
        statusBeforeDisable: S.CONFIGURED_UNPUBLISHED,
      }),
    ).toBe(S.CONFIGURED_UNPUBLISHED);
  });

  it('una tienda que estuvo publicada nunca vuelve publicada sola', () => {
    expect(
      statusOnEnable({ status: S.DISABLED, statusBeforeDisable: S.ACTIVE }),
    ).toBe(S.PAUSED);
    expect(
      statusOnEnable({ status: S.DISABLED, statusBeforeDisable: S.PAUSED }),
    ).toBe(S.PAUSED);
  });

  it('activar algo ya activo no cambia nada', () => {
    for (const status of [
      S.SETUP_IN_PROGRESS,
      S.CONFIGURED_UNPUBLISHED,
      S.PAUSED,
    ]) {
      expect(statusOnEnable({ status, statusBeforeDisable: null })).toBe(
        status,
      );
    }
  });

  it('desactivar recuerda el estado; desactivar dos veces no lo pisa', () => {
    const once = statusOnDisable({
      status: S.CONFIGURED_UNPUBLISHED,
      statusBeforeDisable: null,
    });
    expect(once).toEqual({
      status: S.DISABLED,
      statusBeforeDisable: S.CONFIGURED_UNPUBLISHED,
    });
    expect(statusOnDisable(once)).toEqual(once);
  });

  it('separa habilitación de publicación', () => {
    expect(isModuleEnabled(S.DISABLED)).toBe(false);
    expect(isModuleEnabled(S.SETUP_IN_PROGRESS)).toBe(true);
    expect(isPublished(S.CONFIGURED_UNPUBLISHED)).toBe(false);
    expect(isPublished(S.ACTIVE)).toBe(true);
  });

  it('en C1 nunca se puede publicar: falta la venta y un pago verificado', () => {
    for (const status of Object.values(S)) {
      const blockers = publicationBlockers(status);
      expect(blockers).toContain('SALES_NOT_AVAILABLE');
      expect(blockers).toContain('PAYMENT_METHOD_NOT_CONNECTED');
    }
    expect(publicationBlockers(S.SETUP_IN_PROGRESS)).toContain(
      'SETUP_INCOMPLETE',
    );
    expect(publicationBlockers(S.DISABLED)).toContain('MODULE_DISABLED');
  });
});
