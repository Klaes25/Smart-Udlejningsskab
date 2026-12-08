import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeading } from "../../../../components/ui";
import { readData } from "../../../../lib/data";
import { adminForPage } from "../../../../lib/session";
import { listTrainingCabinets, trainingEnabled } from "../../../../lib/training";
import { TrainingPanel } from "./training-panel";

export const metadata = { title: "AI-træning" };

export default async function TrainingPage() {
  await adminForPage();
  if (!trainingEnabled()) notFound();
  const cabinets = await readData(listTrainingCabinets);
  return <>
    <PageHeading title="AI-træning" description="Tag mærkede billeder i skabet, og hent et datasæt til træning på din computer."
      action={<Link className="button outline-button" href="/admin">Tilbage til overblik</Link>} />
    <TrainingPanel cabinets={cabinets} />
  </>;
}
