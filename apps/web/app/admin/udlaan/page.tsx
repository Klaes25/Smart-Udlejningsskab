import { LoanTable } from "../../../components/records";
import { PageHeading, Panel } from "../../../components/ui";
import { listLoans, readData } from "../../../lib/data";
import { adminForPage } from "../../../lib/session";

export const metadata = { title: "Udlån" };

export default async function LoansPage() {
  await adminForPage();
  const loans = await readData(listLoans);
  return <><PageHeading title="Udlån" description="Registrerede udlån med frister og afleveringer." />
    <Panel title="Seneste udlån"><LoanTable items={loans} /></Panel></>;
}
