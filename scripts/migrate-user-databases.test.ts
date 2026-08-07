import {afterEach,describe,expect,it} from "vitest";
import {existsSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseManager} from "../server/database-manager";
import {migrateUserDatabases} from "./migrate-user-databases";

const directories:string[]=[];
afterEach(()=>{for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});});

describe("user database migration runner",()=>{
  it("previews current databases without writing backups or migration runs",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-user-migrations-"));directories.push(directory);
    const controlDatabasePath=join(directory,"control.sqlite");const userDatabaseRoot=join(directory,"users");const backupDirectory=join(directory,"backups");
    const manager=new DatabaseManager({controlDatabasePath,userDatabaseRoot});manager.acquire("usr_first").release();manager.acquire("usr_second").release();manager.close();
    const report=await migrateUserDatabases({controlDatabasePath,userDatabaseRoot,backupDirectory});
    expect(report.mode).toBe("preview");expect(report.users).toHaveLength(2);expect(report.users.every(item=>item.status==="up_to_date")).toBe(true);expect(existsSync(backupDirectory)).toBe(false);
  });
});
