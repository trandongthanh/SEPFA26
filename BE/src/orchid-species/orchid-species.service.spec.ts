import type { Repository } from 'typeorm';
import { OrchidSpeciesService } from './orchid-species.service';
import type { OrchidSpecies } from './entities/orchid-species.entity';

const PHI_DIEP = {
  id: 'id-1',
  code: 'dendrobium-anosmum',
  vietnameseName: 'Phi điệp tím',
  otherNames: 'Giả hạc',
  scientificName: 'Dendrobium anosmum',
  genus: 'Dendrobium',
  kind: 'SPECIES',
  source: 'Kew POWO',
  searchText: 'phi diep tim gia hac dendrobium anosmum',
  sortOrder: 30,
  isActive: true,
} as OrchidSpecies;

// Query builder giả: mọi hàm nối chuỗi trả lại chính nó, getMany trả rows.
function makeQb(rows: OrchidSpecies[]) {
  const qb = {
    where: jest.fn(),
    andWhere: jest.fn(),
    addSelect: jest.fn(),
    setParameter: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    limit: jest.fn(),
    getMany: jest.fn().mockResolvedValue(rows),
  };
  for (const key of Object.keys(qb) as Array<keyof typeof qb>) {
    if (key !== 'getMany') qb[key].mockReturnValue(qb);
  }
  return qb;
}

function build(rows: OrchidSpecies[]) {
  const qb = makeQb(rows);
  const repo = {
    createQueryBuilder: jest.fn().mockReturnValue(qb),
  } as unknown as Repository<OrchidSpecies>;
  return { service: new OrchidSpeciesService(repo), qb };
}

describe('OrchidSpeciesService.list', () => {
  it('không từ khoá: chỉ dòng đang dùng, theo sort_order, limit mặc định 20, không trả cột nội bộ', async () => {
    const { service, qb } = build([PHI_DIEP]);
    const result = await service.list({});

    expect(qb.where).toHaveBeenCalledWith('s.isActive = true');
    expect(qb.andWhere).not.toHaveBeenCalled();
    expect(qb.orderBy).toHaveBeenCalledWith('s.sortOrder', 'ASC');
    expect(qb.limit).toHaveBeenCalledWith(20);
    expect(result).toEqual([
      {
        id: 'id-1',
        code: 'dendrobium-anosmum',
        vietnameseName: 'Phi điệp tím',
        otherNames: 'Giả hạc',
        scientificName: 'Dendrobium anosmum',
        genus: 'Dendrobium',
        kind: 'SPECIES',
      },
    ]);
  });

  it('có dấu, viết hoa → tìm theo chữ đã bỏ dấu, dòng khớp đầu tên lên trước', async () => {
    const { service, qb } = build([PHI_DIEP]);
    await service.list({ q: 'Phi Điệp', limit: 5 });

    expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('LIKE'), {
      contains: '%phi diep%',
    });
    expect(qb.setParameter).toHaveBeenCalledWith('prefix', 'phi diep%');
    expect(qb.orderBy).toHaveBeenCalledWith('prefix_rank', 'ASC');
    expect(qb.limit).toHaveBeenCalledWith(5);
  });

  it('ký tự % _ của khách được thoát, không thành "khớp mọi thứ"', async () => {
    const { service, qb } = build([]);
    await service.list({ q: '%_' });

    expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), {
      contains: '%\\%\\_%',
    });
  });

  it('từ khoá chỉ có khoảng trắng coi như không có từ khoá', async () => {
    const { service, qb } = build([]);
    await service.list({ q: '   ' });

    expect(qb.andWhere).not.toHaveBeenCalled();
  });
});
