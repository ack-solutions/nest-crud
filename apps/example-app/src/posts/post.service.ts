import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CrudService } from '@ackplus/nest-crud';
import { Post } from '../database/entities/post.entity';

@Injectable()
export class PostService extends CrudService<Post> {
  constructor(
    @InjectRepository(Post)
    public repository: Repository<Post>,
  ) {
    super(repository);
  }

  // Custom methods
  async findPublishedPosts(): Promise<Post[]> {
    return this.repository.find({
      where: { status: 'published' },
      relations: { author: true },
    });
  }

  async findByAuthor(authorId: string): Promise<Post[]> {
    return this.repository.find({
      where: { authorId },
      relations: { author: true },
    });
  }

  async findByStatus(status: string): Promise<Post[]> {
    return this.repository.find({
      where: { status },
    });
  }
}

