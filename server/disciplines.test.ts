import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./db";

const temporaryDirectories:string[]=[];
afterEach(()=>{for(const directory of temporaryDirectories.splice(0))rmSync(directory,{recursive:true,force:true});});

describe("investment discipline migration",()=>{
  it("adds discipline tables without rewriting existing case-review lessons",()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-discipline-migration-"));
    temporaryDirectories.push(directory);
    const databasePath=join(directory,"legacy.sqlite");
    const sqlite=new BetterSqlite3(databasePath);
    sqlite.exec(`CREATE TABLE "__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric
    )`);
    const journal=JSON.parse(readFileSync(resolve("drizzle/meta/_journal.json"),"utf8")) as {entries:Array<{idx:number;tag:string;when:number}>};
    for(const entry of journal.entries.filter(item=>item.idx<=26)){
      const sql=readFileSync(resolve("drizzle",`${entry.tag}.sql`),"utf8");
      sqlite.exec(sql.replaceAll("--> statement-breakpoint",""));
      sqlite.prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)").run(
        createHash("sha256").update(sql).digest("hex"),
        entry.when,
      );
    }
    sqlite.prepare(`INSERT INTO investment_cases
      (id,user_id,symbol,company,title,thesis_summary,case_type,status,opened_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        "legacy-case","local-owner","TEST","测试公司","旧案例","旧论文","event","active","2026-07-01","2026-07-01T00:00:00Z","2026-07-01T00:00:00Z",
      );
    sqlite.prepare(`INSERT INTO case_reviews
      (id,case_id,review_type,reviewed_at,thesis_status,outcome,lessons,next_action,judgment_score,execution_score,result_score,luck_score,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        "legacy-review","legacy-case","event","2026-07-02","unchanged","旧结果","原始 lesson 必须保持不变","observe",3,3,3,3,"2026-07-02T00:00:00Z",
      );
    sqlite.close();

    const migrated=openDatabase(databasePath);
    expect(migrated.sqlite.prepare("SELECT lessons FROM case_reviews WHERE id = ?").get("legacy-review")).toEqual({
      lessons:"原始 lesson 必须保持不变",
    });
    expect(migrated.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='investment_disciplines'").get()).toEqual({
      name:"investment_disciplines",
    });
    expect(migrated.sqlite.prepare("SELECT count(*) AS count FROM investment_disciplines").get()).toEqual({count:0});
    const executionColumns=migrated.sqlite.prepare("PRAGMA table_info(executions)").all() as Array<{name:string;notnull:number;dflt_value:string|null}>;
    const positionColumns=migrated.sqlite.prepare("PRAGMA table_info(snapshot_positions)").all() as Array<{name:string;notnull:number;dflt_value:string|null}>;
    for(const columns of [executionColumns,positionColumns]){
      expect(columns).toEqual(expect.arrayContaining([
        expect.objectContaining({name:"instrument_type",notnull:1,dflt_value:"'equity'"}),
        expect.objectContaining({name:"contract_multiplier",notnull:1,dflt_value:"1"}),
      ]));
    }
    migrated.sqlite.close();
  });
});
