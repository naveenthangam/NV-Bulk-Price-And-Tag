import type { FileRecord } from "../types";

export async function createFileRecord(
  db: D1Database,
  fields: {
    shopId: number;
    jobId?: number | null;
    r2Key: string;
    fileType: FileRecord["file_type"];
    filename: string;
    size?: number | null;
  },
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO files (shop_id, job_id, r2_key, file_type, filename, size, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      fields.shopId,
      fields.jobId ?? null,
      fields.r2Key,
      fields.fileType,
      fields.filename,
      fields.size ?? null,
      Date.now(),
    )
    .first<{ id: number }>();
  if (!row) throw new Error("Failed to create file record");
  return row.id;
}

export async function getFileForShop(
  db: D1Database,
  shopId: number,
  fileId: number,
): Promise<FileRecord | null> {
  return db
    .prepare("SELECT * FROM files WHERE id = ? AND shop_id = ?")
    .bind(fileId, shopId)
    .first<FileRecord>();
}

export async function listFiles(db: D1Database, shopId: number, limit = 20): Promise<FileRecord[]> {
  const res = await db
    .prepare("SELECT * FROM files WHERE shop_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(shopId, limit)
    .all<FileRecord>();
  return res.results;
}

export async function getFileForJob(db: D1Database, jobId: number): Promise<FileRecord | null> {
  return db
    .prepare("SELECT * FROM files WHERE job_id = ? ORDER BY id DESC LIMIT 1")
    .bind(jobId)
    .first<FileRecord>();
}
