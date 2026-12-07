import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrchidSpecies } from './entities/orchid-species.entity';
import type { OrchidSpeciesKind } from './entities/orchid-species.entity';
import type { QueryOrchidSpeciesDto } from './dto/query-orchid-species.dto';
import { escapeLike, toSearchText } from './search-text';

export interface OrchidSpeciesItem {
  id: string;
  code: string;
  vietnameseName: string;
  otherNames: string | null;
  scientificName: string;
  genus: string;
  kind: OrchidSpeciesKind;
}

const DEFAULT_LIMIT = 20;

@Injectable()
export class OrchidSpeciesService {
  constructor(
    @InjectRepository(OrchidSpecies)
    private readonly speciesRepo: Repository<OrchidSpecies>,
  ) {}

  /**
   * GET /orchid-species — chỉ dòng đang dùng (is_active). Có từ khoá thì lọc search_text LIKE '%từ khoá%'
   * (đã bỏ dấu cả hai phía) và đưa dòng có tên BẮT ĐẦU bằng từ khoá lên trước; sau đó theo sort_order, tên.
   */
  async list(query: QueryOrchidSpeciesDto): Promise<OrchidSpeciesItem[]> {
    const keyword = toSearchText(query.q);
    const qb = this.speciesRepo
      .createQueryBuilder('s')
      .where('s.isActive = true');

    if (keyword) {
      const escaped = escapeLike(keyword);
      qb.andWhere(`s.searchText LIKE :contains ESCAPE '\\'`, {
        contains: `%${escaped}%`,
      })
        .addSelect(
          `CASE WHEN s.searchText LIKE :prefix ESCAPE '\\' THEN 0 ELSE 1 END`,
          'prefix_rank',
        )
        .setParameter('prefix', `${escaped}%`)
        .orderBy('prefix_rank', 'ASC')
        .addOrderBy('s.sortOrder', 'ASC');
    } else {
      qb.orderBy('s.sortOrder', 'ASC');
    }

    const rows = await qb
      .addOrderBy('s.vietnameseName', 'ASC')
      // Không join nên dùng LIMIT thẳng (take() sinh truy vấn con, làm rơi cột xếp hạng ở trên).
      .limit(query.limit ?? DEFAULT_LIMIT)
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      vietnameseName: row.vietnameseName,
      otherNames: row.otherNames,
      scientificName: row.scientificName,
      genus: row.genus,
      kind: row.kind,
    }));
  }
}
