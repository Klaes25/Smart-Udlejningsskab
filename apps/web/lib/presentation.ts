import type { EquipmentRow, EventRow } from "./data";

export const equipmentLabels = { available: "Tilgængelig", "on-loan": "Udlånt", maintenance: "Vedligeholdelse", archived: "Arkiveret" };
export const eventLabels: Record<EventRow["type"], string> = {
  equipment_created: "Oprettelse", equipment_updated: "Redigering", equipment_archived: "Arkivering",
  user_created: "Bruger oprettet", user_updated: "Bruger redigeret",
  user_activated: "Bruger aktiveret", user_deactivated: "Bruger deaktiveret",
  cabinet_thresholds_updated: "Klimagrænser ændret", cabinet_climate_changed: "Klimatilstand ændret",
  rfid_enrollment: "RFID-registrering", rfid_card_state: "Brikstatus ændret", rfid_station_token: "RFID-station",
  cabinet_access: "Skabsadgang og afstemning",
  loan_created: "Udlån", loan_returned: "Aflevering",
};
export const cabinetLabels = { unknown: "Ukendt", in_service: "Registreret i drift", out_of_service: "Registreret ude af drift" };

const dateFormat = new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeZone: "Europe/Copenhagen" });
const eventFormat = new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Copenhagen" });

export function formatDate(date: Date, withTime = false) {
  return (withTime ? eventFormat : dateFormat).format(date);
}

export function equipmentStatus(item: EquipmentRow) {
  return item.activeLoanId ? "on-loan" : item.status;
}
