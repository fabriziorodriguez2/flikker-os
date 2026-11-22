/**
 * Para tests unitarios con Prisma simulado: traduce la consulta única de
 * `loadGoalProgressInputs` a los mismos `visit.count` y
 * `rewardGoalBonusStamp.count` (con los mismos `where`) que esas suites ya
 * simulaban antes de C5.1. Así sus aserciones siguen probando la regla
 * histórica. Las compras online cuentan 0, salvo que se pase `commerce`.
 */
type CountMock = (args: { where: Record<string, unknown> }) => unknown;

export function queryRawFromCounts(
  counts: {
    visit: { count: CountMock };
    rewardGoalBonusStamp: { count: CountMock };
  },
  commerce: () => number = () => 0,
) {
  return jest.fn(async (sql: { values: unknown[] }) => {
    const [ids, businessIds, customerIds, activated, closed] = sql.values as [
      string[],
      string[],
      string[],
      string[],
      Array<string | null>,
    ];
    return Promise.all(
      ids.map(async (id, i) => {
        const occurredAt: Record<string, Date> = {
          gt: new Date(activated[i]),
        };
        if (closed[i]) occurredAt.lte = new Date(closed[i]);
        const [visits, bonus] = await Promise.all([
          counts.visit.count({
            where: {
              businessId: businessIds[i],
              customerId: customerIds[i],
              occurredAt,
            },
          }),
          counts.rewardGoalBonusStamp.count({ where: { rewardGoalId: id } }),
        ]);
        return {
          id,
          visit_progress: Number(visits ?? 0),
          bonus_stamps: Number(bonus ?? 0),
          commerce_stamps: commerce(),
        };
      }),
    );
  });
}
