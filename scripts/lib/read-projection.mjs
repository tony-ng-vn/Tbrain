// A legacy installation or a restricted reader may have only the source tables.
// A projection can also decline a request by returning no rows.
export async function projectedRead(client, projected, original, params) {
  if (projected) {
    try {
      const result = await client.query(projected, params);
      if (result.rows.length) return result;
    } catch (error) {
      if (!["42P01", "42501"].includes(error.code)) throw error;
    }
  }
  return client.query(original, params);
}

export const completeCounts = "count(*) filter (where profile='') = 2";
