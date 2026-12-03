import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { UsersModule } from '../users/users.module';
import { BrandKitsModule } from '../brand-kits/brand-kits.module';
import { FeaturesModule } from '../features/features.module';
import { ClipsRepository } from '../clips/clips.repository';
import { StorageService } from '../storage/storage.service';
import { VideosRepository } from './videos.repository';
import { VideosService } from './videos.service';
import { VideosController } from './videos.controller';

@Module({
  imports: [JobsModule, UsersModule, BrandKitsModule, FeaturesModule],
  providers: [VideosRepository, VideosService, StorageService, ClipsRepository],
  controllers: [VideosController],
  // Exported for the retention sweep, which reuses the same delete path so
  // scheduled deletions clean up storage exactly like a user-initiated one.
  exports: [VideosService],
})
export class VideosModule {}
