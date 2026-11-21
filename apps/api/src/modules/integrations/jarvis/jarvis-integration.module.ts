import { Module } from '@nestjs/common';
import { JarvisAuthGuard } from './jarvis-auth.guard';
import { JarvisIntegrationController } from './jarvis-integration.controller';
import { JarvisIntegrationService } from './jarvis-integration.service';

@Module({
  controllers: [JarvisIntegrationController],
  providers: [JarvisIntegrationService, JarvisAuthGuard],
})
export class JarvisIntegrationModule {}
