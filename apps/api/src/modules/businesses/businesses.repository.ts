import { Injectable } from '@nestjs/common';
import {
  BusinessStatus,
  CheckoutLeadStatus,
  CheckoutPlan,
  MembershipRole,
  MembershipStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class BusinessesRepository {
  constructor(private readonly prisma: PrismaService) {}

  findBySlug(slug: string) {
    return this.prisma.business.findUnique({ where: { slug } });
  }

  /**
   * Parte 5F: el único dato de User que necesita el checkout — si ya dejó
   * un WhatsApp. Un `select` mínimo, no toda la fila; evita traer una
   * dependencia nueva de `AuthRepository` a este módulo por un solo campo.
   */
  findRequesterNotificationWhatsapp(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { notificationWhatsapp: true },
    });
  }

  /**
   * Checkout Pro AUTENTICADO (Parte 5): ¿hay ya un `CheckoutLead` de ESTE
   * Business y ESTE plan todavía en curso? Incluye
   * `CHECKOUT_RECONCILIATION_REQUIRED` a propósito — reusarlo deja que
   * `CheckoutLeadsService.createCheckout` tire su propio 409 explícito en
   * vez de crear un lead nuevo sobre una ambigüedad sin resolver.
   */
  findInProgressCheckoutLead(businessId: string, plan: CheckoutPlan) {
    return this.prisma.checkoutLead.findFirst({
      where: {
        businessId,
        plan,
        status: {
          notIn: [
            CheckoutLeadStatus.PAID,
            CheckoutLeadStatus.FAILED,
            CheckoutLeadStatus.EXPIRED,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
  }

  /**
   * Crea un `CheckoutLead` para el checkout AUTENTICADO — a propósito NO
   * completa `name`/`businessName`/`phoneE164` (son del formulario público
   * viejo, nullable desde Parte 5): la identidad real de este lead vive en
   * `businessId`/`requestedByUserId`. `email` sí se completa (con el del
   * User autenticado) porque es el `payer_email` real que viaja a Mercado
   * Pago.
   */
  createAuthenticatedCheckoutLead(input: {
    businessId: string;
    requestedByUserId: string;
    email: string;
    plan: CheckoutPlan;
  }) {
    return this.prisma.checkoutLead.create({
      data: {
        businessId: input.businessId,
        requestedByUserId: input.requestedByUserId,
        email: input.email,
        plan: input.plan,
        status: CheckoutLeadStatus.PENDING,
      },
      select: { id: true },
    });
  }

  findById(id: string) {
    return this.prisma.business.findUnique({ where: { id } });
  }

  findCommerceNav(businessId: string) {
    return this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { status: true, introSeenAt: true, setupStep: true },
    });
  }

  findBrandProfile(id: string) {
    return this.prisma.business.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        logoUrl: true,
        primaryColor: true,
        secondaryColor: true,
        toneOfVoice: true,
        whatsappUrl: true,
        website: true,
        shortBio: true,
        signatureText: true,
        benefitText: true,
        qrA4Title: true,
        qrA4Subtitle: true,
        qrA4BgColor: true,
        loyaltyCardColor: true,
        loyaltyCardTextColor: true,
        loyaltyCardBackgroundImage: true,
        loyaltyStampAreaColor: true,
        loyaltyStampColor: true,
        loyaltyStampIcon: true,
        loyaltyShowBusinessName: true,
        loyaltyStampBackgroundPattern: true,
        loyaltyStampBackgroundOpacity: true,
        checkinWelcomeMessage: true,
        checkinBackgroundColor: true,
        googleBusinessProfileUrl: true,
        defaultReviewRedirectUrl: true,
      },
    });
  }

  findMembershipStatus(businessId: string, userId: string) {
    return this.prisma.membership.findUnique({
      where: { userId_businessId: { userId, businessId } },
      select: { status: true },
    });
  }

  findAllForUser(userId: string) {
    return this.prisma.membership.findMany({
      where: { userId, status: MembershipStatus.ACTIVE },
      select: {
        role: true,
        business: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            industry: true,
            country: true,
            logoUrl: true,
            createdAt: true,
          },
        },
      },
    });
  }

  /**
   * Creates a business + OWNER membership atomically.
   * Slug uniqueness is checked inside the transaction to prevent TOCTOU.
   * Returns null if slug is already taken, otherwise the created business.
   */
  async createWithOwner(
    data: {
      name: string;
      slug: string;
      country: string;
      timezone: string;
      currency: string;
      legalName?: string;
      industry?: string;
      vertical?: string;
      description?: string;
      website?: string;
      phone?: string;
      email?: string;
      logoUrl?: string;
      primaryColor?: string;
      secondaryColor?: string;
      toneOfVoice?: string;
      whatsappUrl?: string;
      shortBio?: string;
      signatureText?: string;
    },
    userId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.business.findUnique({
        where: { slug: data.slug },
      });
      if (existing) return null;

      const created = await tx.business.create({
        // `onboardingCompletedAt` se marca acá aunque no haya habido wizard:
        // este negocio lo configura un operador, no su dueño, y el guard de
        // `/dashboard` usa NULL para decir "falta terminar /comenzar".
        // Dejarlo nulo mandaría al OWNER al onboarding self-service.
        data: {
          ...data,
          status: BusinessStatus.DRAFT,
          onboardingCompletedAt: new Date(),
        },
      });

      await tx.membership.create({
        data: {
          userId,
          businessId: created.id,
          role: MembershipRole.OWNER,
          status: MembershipStatus.ACTIVE,
        },
      });

      return created;
    });
  }

  update(
    id: string,
    data: Parameters<PrismaService['business']['update']>[0]['data'],
  ) {
    return this.prisma.business.update({ where: { id }, data });
  }

  updateStatus(id: string, status: BusinessStatus) {
    return this.prisma.business.update({
      where: { id },
      data: {
        status,
        archivedAt: status === BusinessStatus.ARCHIVED ? new Date() : undefined,
      },
    });
  }
}
