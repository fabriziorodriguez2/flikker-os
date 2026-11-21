import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { JarvisAuthGuard } from './jarvis-auth.guard';
import { JarvisScopes } from './jarvis.constants';
import { JarvisIntegrationService } from './jarvis-integration.service';
import {
  ActivityQueryDto,
  BusinessesQueryDto,
  MetricsQueryDto,
  SubscriptionsQueryDto,
} from './dto/jarvis-query.dto';

@Controller('integrations/jarvis/v1')
@UseGuards(ThrottlerGuard, JarvisAuthGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class JarvisIntegrationController {
  constructor(private readonly service: JarvisIntegrationService) {}

  @Get('health')
  @JarvisScopes('health:read')
  health() {
    return this.service.health();
  }

  @Get('businesses')
  @JarvisScopes('businesses:read')
  businesses(@Query() query: BusinessesQueryDto) {
    return this.service.businesses(query);
  }

  @Get('businesses/:id/summary')
  @JarvisScopes('businesses:read')
  summary(@Param('id') id: string) {
    return this.service.businessSummary(id);
  }

  @Get('businesses/:id/activity')
  @JarvisScopes('businesses:read', 'metrics:read')
  activity(@Param('id') id: string, @Query() query: ActivityQueryDto) {
    return this.service.activity(id, query);
  }

  @Get('metrics')
  @JarvisScopes('metrics:read')
  metrics(@Query() query: MetricsQueryDto) {
    return this.service.metrics(query);
  }

  @Get('subscriptions')
  @JarvisScopes('subscriptions:read')
  subscriptions(@Query() query: SubscriptionsQueryDto) {
    return this.service.subscriptions(query);
  }

  @Get('billing')
  @JarvisScopes('billing:read')
  billing(@Query() query: SubscriptionsQueryDto) {
    return this.service.billing(query);
  }

  @Get('product')
  @JarvisScopes('product:read')
  product() {
    return this.service.product();
  }
}
