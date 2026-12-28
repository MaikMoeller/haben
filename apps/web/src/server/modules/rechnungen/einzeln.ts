import { reportInternalError, userMessage } from "../../errors.ts";

/** Ein Fehler bei einer Rechnung hält die übrigen nicht auf; was am Fehler nicht für Menschen ist, geht nur ins Protokoll */
export async function einzeln<T>(wobei: string, arbeit: () => Promise<T>, gescheitert: (grund: string) => T): Promise<T> {
  try {
    return await arbeit();
  } catch (error) {
    return gescheitert(userMessage(error) ?? reportInternalError(wobei, error));
  }
}
