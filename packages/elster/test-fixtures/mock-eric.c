/*
 * Nachbildung von libericapi.so für Tests der koffi-Anbindung. Kein echtes ERiC.
 * ERIC_MAJOR wählt die Signatur von EricBearbeiteVorgang: bis 43 mit Transferhandle, ab 44 ohne.
 * Die Hersteller-ID 00000 lehnt der Nachbau ab wie ERiC einen Verstoß gegen eine Prüfregel: ERIC_GLOBAL_PRUEF_FEHLER
 * und der Grund im Rückgabepuffer (EricBearbeiteVorgang.xsd). Der Text der Meldung ist erfunden.
 * Kz 83 mit „ANTWORT<Code>“ endet beim Senden mit diesem Code, ohne Antwort des Servers.
 */
#ifndef ERIC_MAJOR
#define ERIC_MAJOR 45
#endif
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct { char* s; } Puffer;
typedef struct { uint32_t version, vorschau, duplexDruck; const char* pdfName; const char* fussText; void* pdfCallback; void* pdfCallbackBenutzerdaten; } druck_t;
typedef struct { uint32_t version; uint32_t zertifikatHandle; const char* pin; } crypto_t;
static void put(Puffer* p, const char* s){ free(p->s); p->s = strdup(s); }
int EricInitialisiere(const char* plugin, const char* log){ fprintf(stderr,"init %s %s\n",plugin,log); return 0; }
int EricBeende(void){ return 0; }
Puffer* EricRueckgabepufferErzeugen(void){ return calloc(1,sizeof(Puffer)); }
const char* EricRueckgabepufferInhalt(Puffer* p){ return p->s ? p->s : ""; }
int EricRueckgabepufferFreigeben(Puffer* p){ free(p->s); free(p); return 0; }
int EricHoleFehlerText(int c, Puffer* p){ char b[64]; snprintf(b,64,"Text zu %d äö",c); put(p,b); return 0; }
int EricGetHandleToCertificate(uint32_t* h, uint32_t* pin, const char* path){ FILE* f=fopen(path,"rb"); if(!f) return 610201016; fclose(f); *h=42; *pin=1; return 0; }
int EricCloseHandleToCertificate(uint32_t h){ return h==42?0:1; }
static char einstellung[64] = "-";
int EricEinstellungSetzen(const char* name, const char* wert){ snprintf(einstellung,64,"%s=%s",name,wert); return 0; }
int EricVersion(Puffer* p){
  char b[256];
  snprintf(b,256,"<EricVersion><Bibliothek><Name>libericapi.so</Name><Produktversion>%d, 1, 3, 0</Produktversion></Bibliothek></EricVersion>", ERIC_MAJOR);
  put(p,b);
  return 0;
}
/* th: "(nil)" oder "handle" bis ERiC 43, "keins" ab ERiC 44 */
static int bearbeite(const char* d, const char* v, uint32_t flags, const druck_t* dr, const crypto_t* cr, const char* th, Puffer* r, Puffer* s){
  char b[512];
  if (strstr(d,"<HerstellerID>00000</HerstellerID>")) {
    put(r,"<EricBearbeiteVorgang><FehlerRegelpruefung><Nutzdatenticket>1</Nutzdatenticket><Text>Die HerstellerID ist nicht zugelassen.</Text>"
      "</FehlerRegelpruefung></EricBearbeiteVorgang>");
    return 610001002;
  }
  snprintf(b,512,"<R><V>%s</V><F>%u</F><D>%u:%s</D><C>%u:%u:%s</C><L>%zu</L><TH>%s</TH><E>%s</E></R>", v, flags, dr?dr->version:0, dr&&dr->pdfName?dr->pdfName:"-", cr?cr->version:0, cr?cr->zertifikatHandle:0, cr&&cr->pin?cr->pin:"-", strlen(d), th, einstellung);
  put(r,b);
  const char* antwort = strstr(d,"ANTWORT");
  int code;
  if ((flags & 4) && antwort && sscanf(antwort,"ANTWORT%9d",&code) == 1) return code;
  if (dr && dr->pdfName){ FILE* f=fopen(dr->pdfName,"wb"); fputs("%PDF-mock",f); fclose(f); }
  if (flags & 4) put(s,"<Elster><TransferHeader><TransferTicket>tt-123</TransferTicket></TransferHeader></Elster>");
  if ((flags & 4) && strcmp(v,"PostfachAnfrage_32")==0) put(s,
    "<Elster xmlns=\"http://www.elster.de/elsterxml/schema/v11\"><DatenTeil><Nutzdatenblock><Nutzdaten>"
    "<Datenabholung xmlns=\"http://finkonsens.de/elster/elsterdatenabholung/v3\" version=\"32\"><PostfachAnfrage>"
    "<DatenartBereitstellung name=\"DivaBescheidESt\" anzahltreffer=\"1\"><Bereitstellung id=\"b-1\" groesse=\"20\">"
    "<Meta name=\"veranlagungszeitraum\">2025</Meta>"
    "<Anhang><Dateibezeichnung>Bescheid</Dateibezeichnung><Dateityp>application/pdf</Dateityp><DateiReferenzId>ref-1</DateiReferenzId><DateiGroesse>12</DateiGroesse></Anhang>"
    "<Anhang><Dateibezeichnung>Weg</Dateibezeichnung><Dateityp>application/pdf</Dateityp><DateiReferenzId>fehlt</DateiReferenzId><DateiGroesse>1</DateiGroesse></Anhang>"
    "</Bereitstellung></DatenartBereitstellung></PostfachAnfrage></Datenabholung></Nutzdaten></Nutzdatenblock></DatenTeil></Elster>");
  if (strstr(d,"CRASH")) { *(volatile int*)0 = 1; }
  return 0;
}
#if ERIC_MAJOR < 44
int EricBearbeiteVorgang(const char* d, const char* v, uint32_t flags, const druck_t* dr, const crypto_t* cr, uint32_t* th, Puffer* r, Puffer* s){
  return bearbeite(d, v, flags, dr, cr, th ? "handle" : "(nil)", r, s);
}
#else
int EricBearbeiteVorgang(const char* d, const char* v, uint32_t flags, const druck_t* dr, const crypto_t* cr, Puffer* r, Puffer* s){
  return bearbeite(d, v, flags, dr, cr, "keins", r, s);
}
#endif
