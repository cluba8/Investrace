import { DecisionRecordsPage } from "../../src/ui";

export default async function Page({searchParams}:{searchParams:Promise<{status?:string}>}) {
  const {status}=await searchParams;
  return <DecisionRecordsPage initialStatus={status}/>;
}
