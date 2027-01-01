import { ValidationPipe } from '@nestjs/common';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import type { CurrentUserData } from '../auth/types/current-user.type';
import {
  QueryDashboardFinanceDto,
  QueryDashboardOverviewDto,
  QueryDashboardTasksDto,
} from './dto/query-dashboard.dto';
import { ProviderDashboardController } from './provider-dashboard.controller';
import type { ProviderDashboardService } from './provider-dashboard.service';

describe('ProviderDashboardController', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const user: CurrentUserData = {
    accountId: 'acc-1',
    role: 'PROVIDER',
  };

  let service: {
    getOverview: jest.Mock;
    getAnalytics: jest.Mock;
    getTasks: jest.Mock;
    getFinance: jest.Mock;
  };
  let controller: ProviderDashboardController;

  beforeEach(() => {
    service = {
      getOverview: jest.fn(() => Promise.resolve({ ok: 'overview' })),
      getAnalytics: jest.fn(() => Promise.resolve({ ok: 'analytics' })),
      getTasks: jest.fn(() => Promise.resolve({ ok: 'tasks' })),
      getFinance: jest.fn(() => Promise.resolve({ ok: 'finance' })),
    };
    controller = new ProviderDashboardController(
      service as unknown as ProviderDashboardService,
    );
  });

  it('bắt buộc role PROVIDER ở cấp controller', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      ProviderDashboardController,
    ) as string[];
    expect(roles).toEqual(['PROVIDER']);
  });

  it('uỷ quyền đầy đủ 4 route sang service bằng accountId từ JWT', async () => {
    await controller.getOverview(user, { range: '7D', urgentLimit: 5 });
    expect(service.getOverview).toHaveBeenCalledWith('acc-1', {
      range: '7D',
      urgentLimit: 5,
    });

    await controller.getAnalytics(user, { range: '30D', topLimit: 8 });
    expect(service.getAnalytics).toHaveBeenCalledWith('acc-1', {
      range: '30D',
      topLimit: 8,
    });

    await controller.getTasks(user, { category: 'CARE_REPORT', page: 1 });
    expect(service.getTasks).toHaveBeenCalledWith('acc-1', {
      category: 'CARE_REPORT',
      page: 1,
    });

    await controller.getFinance(user, { status: 'PENDING', type: 'PAYOUT' });
    expect(service.getFinance).toHaveBeenCalledWith('acc-1', {
      status: 'PENDING',
      type: 'PAYOUT',
    });
  });

  it('ValidationPipe chặn trường lạ và enum sai, chuyển đúng overdueOnly="false" -> false', async () => {
    await expect(
      pipe.transform(
        { range: 'INVALID' },
        { type: 'query', metatype: QueryDashboardOverviewDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        { providerId: 'someone-else' },
        { type: 'query', metatype: QueryDashboardOverviewDto },
      ),
    ).rejects.toThrow();

    const parsedTasks = (await pipe.transform(
      { overdueOnly: 'false', page: '2', limit: '15' },
      { type: 'query', metatype: QueryDashboardTasksDto },
    )) as QueryDashboardTasksDto;
    expect(parsedTasks.overdueOnly).toBe(false);
    expect(parsedTasks.page).toBe(2);
    expect(parsedTasks.limit).toBe(15);

    await expect(
      pipe.transform(
        { type: 'REFUND' },
        { type: 'query', metatype: QueryDashboardFinanceDto },
      ),
    ).rejects.toThrow();
  });
});
