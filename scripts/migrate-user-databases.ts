import {randomUUID} from "node:crypto";
import {chmodSync,existsSync,mkdirSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import BetterSqlite3 from "better-sqlite3";
import {controlSchemaStatements,CONTROL_SCHEMA_VERSION} from "../db/control-schema";
import {currentBusinessSchemaVersion,openDatabase,requiredBusinessSchemaVersion} from "../server/db";

type UserRow={subject_id:string;database_id:string;status:string};
export type UserDatabaseMigrationResult={databaseId:string;fromVersion:number;toVersion:number;status:"up_to_date"|"planned"|"applied"|"failed";backupPath:string|null;errorCode:string|null};

export async function migrateUserDatabases(options:{controlDatabasePath:string;userDatabaseRoot:string;apply?:boolean;backupDirectory?:string;concurrency?:number;now?:()=>Date}){
  const controlPath=resolve(options.controlDatabasePath);const root=resolve(options.userDatabaseRoot);const now=options.now??(()=>new Date());
  if(!existsSync(controlPath))throw new Error(`Control database does not exist: ${controlPath}`);
  const control=new BetterSqlite3(controlPath,options.apply?{}:{readonly:true,fileMustExist:true});
  try{
    if(options.apply)applyControlSchema(control,now().toISOString());
    const users=control.prepare("SELECT subject_id, database_id, status FROM service_users WHERE status IN ('active', 'migration_failed') ORDER BY database_id").all() as UserRow[];
    const targetVersion=requiredBusinessSchemaVersion();const results:UserDatabaseMigrationResult[]=[];
    const concurrency=positiveInteger(options.concurrency??Number(process.env.INVESTRACE_BACKGROUND_DB_CONCURRENCY||2),"concurrency");
    for(let index=0;index<users.length;index+=concurrency){
      const batch=users.slice(index,index+concurrency);
      results.push(...await Promise.all(batch.map(user=>migrateOne({user,root,control,apply:Boolean(options.apply),backupDirectory:options.backupDirectory,targetVersion,now}))));
    }
    return {mode:options.apply?"apply" as const:"preview" as const,targetVersion,users:results};
  }finally{control.close();}
}

async function migrateOne(input:{user:UserRow;root:string;control:BetterSqlite3.Database;apply:boolean;backupDirectory?:string;targetVersion:number;now:()=>Date}):Promise<UserDatabaseMigrationResult>{
  assertDatabaseId(input.user.database_id);const path=resolve(input.root,input.user.database_id,"investrace.sqlite");
  if(!path.startsWith(`${input.root}/`)||!existsSync(path))return {databaseId:input.user.database_id,fromVersion:0,toVersion:input.targetVersion,status:"failed",backupPath:null,errorCode:"database_missing"};
  const before=new BetterSqlite3(path,{readonly:true,fileMustExist:true});let fromVersion=0;
  try{verifyOwner(before,input.user.subject_id);if(String(before.pragma("integrity_check",{simple:true}))!=="ok")throw new Error("integrity_check_failed");fromVersion=currentBusinessSchemaVersion(before);}
  catch(error){return {databaseId:input.user.database_id,fromVersion,toVersion:input.targetVersion,status:"failed",backupPath:null,errorCode:error instanceof Error?error.message:"database_verification_failed"};}
  finally{before.close();}
  if(fromVersion>=input.targetVersion){if(input.apply&&input.user.status==="migration_failed")input.control.prepare("UPDATE service_users SET status = 'active', last_seen_at = ? WHERE subject_id = ?").run(input.now().toISOString(),input.user.subject_id);return {databaseId:input.user.database_id,fromVersion,toVersion:input.targetVersion,status:"up_to_date",backupPath:null,errorCode:null};}
  if(!input.apply)return {databaseId:input.user.database_id,fromVersion,toVersion:input.targetVersion,status:"planned",backupPath:null,errorCode:null};
  const stamp=input.now().toISOString().replaceAll(":","-");const backupRoot=resolve(input.backupDirectory??join(dirname(input.control.name),"user-database-backups",stamp));secureDirectory(backupRoot);
  const backupPath=join(backupRoot,`${input.user.database_id}.sqlite`);const runId=randomUUID();
  input.control.prepare("INSERT INTO database_migration_runs(id,database_id,target_version,status,started_at,completed_at,error_code) VALUES (?, ?, ?, 'running', ?, NULL, NULL)").run(runId,input.user.database_id,String(input.targetVersion),input.now().toISOString());
  try{
    const source=new BetterSqlite3(path,{readonly:true,fileMustExist:true});try{await source.backup(backupPath);}finally{source.close();}chmodSync(backupPath,0o600);
    const backup=new BetterSqlite3(backupPath,{readonly:true,fileMustExist:true});try{verifyOwner(backup,input.user.subject_id);if(String(backup.pragma("integrity_check",{simple:true}))!=="ok")throw new Error("backup_integrity_check_failed");}finally{backup.close();}
    const migrated=openDatabase(path);migrated.sqlite.close();
    const verified=new BetterSqlite3(path,{readonly:true,fileMustExist:true});try{verifyOwner(verified,input.user.subject_id);if(currentBusinessSchemaVersion(verified)<input.targetVersion)throw new Error("schema_version_incomplete");if(String(verified.pragma("integrity_check",{simple:true}))!=="ok")throw new Error("integrity_check_failed");}finally{verified.close();}
    input.control.transaction(()=>{input.control.prepare("UPDATE database_migration_runs SET status = 'succeeded', completed_at = ? WHERE id = ?").run(input.now().toISOString(),runId);input.control.prepare("UPDATE service_users SET status = 'active', last_seen_at = ? WHERE subject_id = ?").run(input.now().toISOString(),input.user.subject_id);})();
    return {databaseId:input.user.database_id,fromVersion,toVersion:input.targetVersion,status:"applied",backupPath,errorCode:null};
  }catch(error){
    const errorCode=error instanceof Error?error.message.slice(0,120):"migration_failed";
    input.control.transaction(()=>{input.control.prepare("UPDATE database_migration_runs SET status = 'failed', completed_at = ?, error_code = ? WHERE id = ?").run(input.now().toISOString(),errorCode,runId);input.control.prepare("UPDATE service_users SET status = 'migration_failed' WHERE subject_id = ?").run(input.user.subject_id);})();
    return {databaseId:input.user.database_id,fromVersion,toVersion:input.targetVersion,status:"failed",backupPath:existsSync(backupPath)?backupPath:null,errorCode};
  }
}

function verifyOwner(db:BetterSqlite3.Database,subject:string){const rows=db.prepare("SELECT subject_id FROM investrace_database_owner").pluck().all();if(rows.length!==1||rows[0]!==subject)throw new Error("database_owner_mismatch");}
function assertDatabaseId(value:string){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))throw new Error("invalid_database_id");}
function positiveInteger(value:number,label:string){if(!Number.isSafeInteger(value)||value<=0)throw new Error(`${label} must be a positive integer`);return value;}
function secureDirectory(path:string){mkdirSync(path,{recursive:true,mode:0o700});chmodSync(path,0o700);}
function applyControlSchema(db:BetterSqlite3.Database,appliedAt:string){db.transaction(()=>{for(const statement of controlSchemaStatements)db.exec(statement);db.prepare("INSERT INTO control_schema_version(version,applied_at) VALUES (?, ?) ON CONFLICT(version) DO NOTHING").run(CONTROL_SCHEMA_VERSION,appliedAt);})();}
function cliValue(argv:string[],name:string){const index=argv.indexOf(name);return index<0?undefined:argv[index+1];}

if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  const argv=process.argv.slice(2);
  migrateUserDatabases({controlDatabasePath:cliValue(argv,"--control-db")??process.env.INVESTRACE_CONTROL_DATABASE_PATH??"data/control/investrace-control.sqlite",userDatabaseRoot:cliValue(argv,"--user-db-root")??process.env.INVESTRACE_USER_DATABASE_ROOT??"data/users",backupDirectory:cliValue(argv,"--backup-dir"),apply:argv.includes("--apply")})
    .then(report=>process.stdout.write(`${JSON.stringify(report,null,2)}\n`)).catch(error=>{process.stderr.write(`${error instanceof Error?error.message:String(error)}\n`);process.exitCode=1;});
}
