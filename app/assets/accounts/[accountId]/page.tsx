import { AssetAccountPage } from "../../../../src/assets-ui";

export default async function Page({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;
  return <AssetAccountPage accountId={accountId} />;
}
