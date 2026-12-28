// Official aerial photography, for places nobody has published a photo of.
//
// A place without a picture used to get a designed colour cover. But the place
// itself HAS been photographed: national and regional mapping agencies fly their
// whole territory every few years and publish the result as open data, sharp
// enough to see the pistes, the roof and the car park. So a photoless place now
// shows the real place, from above, cut out at its own coordinates — never a
// stand-in, and always labelled as an aerial view with the agency's name.
//
// Only services that allow this use without a key are listed (public domain,
// CC BY, or a national open-data licence); each needs its credit shown, which
// the image route burns into the picture itself so it can never be lost.
//
// Shared by the client (does this spot have cover at all?) and the image route
// (which service to ask), so keep it free of server-only imports.

export interface AerialProvider {
  id: string;
  credit: string;
  /** west, south, east, north — a coarse hint; the route checks the pixels. */
  box: [number, number, number, number];
  kind: 'xyz' | 'wms';
  /** xyz: a template with {z} {x} {y}. wms: the service's base address. */
  url: string;
  layer?: string;
  maxZoom: number;
}

const de = (id: string, land: string, box: AerialProvider['box'], url: string, layer: string): AerialProvider =>
  ({ id, credit: `© GeoBasis-DE / ${land}`, box, kind: 'wms', url, layer, maxZoom: 19 });

// Order matters where boxes overlap: the first service with real pixels wins.
export const AERIAL_PROVIDERS: AerialProvider[] = [
  { id: 'at', credit: '© basemap.at', box: [9.5, 46.35, 17.2, 49.05], kind: 'xyz', maxZoom: 19,
    url: 'https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg' },
  { id: 'ch', credit: '© swisstopo', box: [5.9, 45.8, 10.55, 47.85], kind: 'xyz', maxZoom: 19,
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg' },
  { id: 'bz', credit: '© Provinz Bozen', box: [10.35, 46.2, 12.5, 47.1], kind: 'wms', maxZoom: 19,
    url: 'https://geoservices.buergernetz.bz.it/mapproxy/ows', layer: 'p_bz-Orthoimagery:Aerial-2023-RGB' },
  { id: 'tn', credit: '© Provincia di Trento', box: [10.45, 45.65, 12.0, 46.55], kind: 'wms', maxZoom: 18,
    url: 'https://siat.provincia.tn.it/geoserver/stem/ecw-rgb-2015/wms', layer: 'ecw-rgb-2015' },
  { id: 'si', credit: '© GURS', box: [13.35, 45.4, 16.65, 46.9], kind: 'wms', maxZoom: 18,
    url: 'https://ipi.eprostor.gov.si/wms-si-gurs-dts/wms', layer: 'SI.GURS.ZPDZ:DOF025' },
  { id: 'cz', credit: '© ČÚZK', box: [12.05, 48.5, 18.9, 51.1], kind: 'wms', maxZoom: 19,
    url: 'https://ags.cuzk.gov.cz/arcgis1/services/ORTOFOTO/MapServer/WMSServer', layer: '0' },
  { id: 'by', credit: '© Bayerische Vermessungsverwaltung', box: [8.95, 47.25, 13.9, 50.6], kind: 'xyz', maxZoom: 19,
    url: 'https://wmtsod1.bayernwolke.de/wmts/by_dop/smerc/{z}/{x}/{y}' },
  de('bw', 'LGL-BW', [7.5, 47.5, 10.5, 49.8], 'https://owsproxy.lgl-bw.de/owsproxy/ows/WMS_LGL-BW_ATKIS_DOP_20_C', 'IMAGES_DOP_20_RGB'),
  de('be', 'Berlin', [13.05, 52.33, 13.8, 52.7], 'https://gdi.berlin.de/services/wms/truedop_2024', 'truedop_2024'),
  de('bb', 'LGB', [11.25, 51.35, 14.8, 53.6], 'https://isk.geobasis-bb.de/mapproxy/dop20c/service/wms', 'bebb_dop20c'),
  de('sn', 'GeoSN', [11.85, 50.15, 15.05, 51.7], 'https://geodienste.sachsen.de/wms_geosn_dop-rgb/guest', 'sn_dop_020'),
  de('nw', 'NRW', [5.85, 50.3, 9.5, 52.55], 'https://www.wms.nrw.de/geobasis/wms_nw_dop', 'nw_dop_rgb'),
  de('he', 'HVBG', [7.75, 49.35, 10.25, 51.7], 'https://www.gds-srv.hessen.de/cgi-bin/lika-services/ogc-free-images.ows', 'he_dop20_rgb'),
  de('rp', 'LVermGeoRP', [6.1, 48.95, 8.55, 50.95], 'https://geo4.service24.rlp.de/wms/rp_dop20.fcgi', 'rp_dop20'),
  de('th', 'TLBG', [9.85, 50.2, 12.7, 51.7], 'https://www.geoproxy.geoportal-th.de/geoproxy/services/DOP', 'th_dop'),
  de('st', 'LVermGeo LSA', [10.55, 50.9, 13.2, 53.05], 'https://www.geodatenportal.sachsen-anhalt.de/wss/service/ST_LVermGeo_DOP_WMS_OpenData/guest', 'lsa_lvermgeo_dop20_2'),
  de('ni', 'LGLN', [6.3, 51.28, 11.6, 53.95], 'https://opendata.lgln.niedersachsen.de/doorman/noauth/dop_wms', 'ni_dop20'),
  de('mv', 'LAiV M-V', [10.55, 53.1, 14.45, 54.75], 'https://www.geodaten-mv.de/dienste/adv_dop', 'mv_dop'),
  de('sh', 'LVermGeo SH', [7.8, 53.35, 11.35, 55.1], 'https://dienste.gdi-sh.de/WMS_SH_DOP20col_OpenGBD', 'sh_dop20_rgb'),
  { id: 'vl', credit: '© Digitaal Vlaanderen', box: [2.5, 50.65, 5.95, 51.55], kind: 'wms', maxZoom: 19,
    url: 'https://geo.api.vlaanderen.be/OMWRGBMRVL/wms', layer: 'Ortho' },
  { id: 'nl', credit: '© PDOK', box: [3.3, 50.7, 7.25, 53.6], kind: 'xyz', maxZoom: 19,
    url: 'https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg' },
  { id: 'pl', credit: '© GUGiK', box: [14.1, 49.0, 24.2, 54.9], kind: 'xyz', maxZoom: 18,
    url: 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTOFOTOMAPA&STYLE=default&TILEMATRIXSET=EPSG:3857&FORMAT=image/jpeg&TILEMATRIX=EPSG:3857:{z}&TILEROW={y}&TILECOL={x}' },
  { id: 'es', credit: '© PNOA, IGN España', box: [-9.4, 35.9, 4.4, 43.85], kind: 'xyz', maxZoom: 19,
    url: 'https://www.ign.es/wmts/pnoa-ma?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=OI.OrthoimageCoverage&STYLE=default&TILEMATRIXSET=GoogleMapsCompatible&FORMAT=image/jpeg&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}' },
  { id: 'pt', credit: '© DGT Portugal', box: [-9.55, 36.9, -6.15, 42.2], kind: 'wms', maxZoom: 18,
    url: 'https://ortos.dgterritorio.gov.pt/wms/ortosat2023', layer: 'ortoSat2023-CorVerdadeira' },
  { id: 'fr', credit: '© IGN France', box: [-5.2, 41.3, 9.6, 51.1], kind: 'xyz', maxZoom: 19,
    url: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}' },
  { id: 'fi', credit: '© Maanmittauslaitos', box: [19.4, 59.7, 31.6, 70.1], kind: 'wms', maxZoom: 18,
    url: 'https://tiles.kartat.kapsi.fi/ortokuva', layer: 'ortokuva' },
  { id: 'jp', credit: '© GSI Japan', box: [122.9, 24.0, 146.0, 45.6], kind: 'xyz', maxZoom: 18,
    url: 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg' },
  { id: 'nsw', credit: '© NSW Spatial Services', box: [140.95, -37.55, 153.7, -28.1], kind: 'xyz', maxZoom: 19,
    url: 'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}' },
  // USGS serves the whole planet at low detail, so its boxes stay on US soil.
  ...([[-124.8, 24.4, -66.9, 49.4], [-160.4, 18.8, -154.7, 22.3], [-170, 54.5, -129.9, 71.5]] as AerialProvider['box'][])
    .map((box, i): AerialProvider => ({ id: `us${i}`, credit: 'USGS', box, kind: 'xyz', maxZoom: 16,
      url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}' })),
];

export function providersAt(lat: number, lng: number): AerialProvider[] {
  return AERIAL_PROVIDERS.filter(({ box: [w, s, e, n] }) => lng >= w && lng <= e && lat >= s && lat <= n);
}

/** How close to look, by what the place is: a ski area is wide, a café is not. */
export function aerialZoom(category: string): number {
  if (category === 'snow') return 15;
  if (category === 'outdoors' || category === 'travel') return 16;
  return 18;
}

export interface AerialSubject {
  id: string;
  category: string;
  isEvent?: boolean;
  location?: { lat: number; lng: number };
}

// Listings that arrive with their venue's own coordinates. Others may be pinned
// on the middle of their town, and a picture of the town square is not a
// picture of the event.
const EXACT_VENUE_PIN = /^(tm|sg|ef)_/;

/**
 * The aerial picture for a post, or null when it has no exact pin or lies
 * outside every service's area. Coordinates are rounded to ~1 m so the same
 * place always asks for the same (cached) picture.
 */
export function aerialPath(post: AerialSubject): string | null {
  const lat = post.location?.lat, lng = post.location?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number' || (!lat && !lng)) return null;
  if (post.isEvent && !EXACT_VENUE_PIN.test(post.id)) return null;
  if (providersAt(lat, lng).length === 0) return null;
  return `/api/aerial?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&z=${aerialZoom(post.category)}`;
}
