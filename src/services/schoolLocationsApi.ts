import { requestJson } from './http';

export interface SchoolDistrictItem {
  id: number;
  code: string;
  name: string;
  region: string | null;
  notes: string | null;
  isActive: boolean;
  zoneCount: number;
  schoolCount: number;
  batchReferenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolZoneItem {
  id: number;
  districtId: number;
  districtCode: string;
  districtName: string;
  code: string;
  name: string;
  notes: string | null;
  isActive: boolean;
  schoolCount: number;
  batchReferenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface IncompleteSchoolItem {
  id: number;
  customerCode: string;
  companyName: string;
  name: string;
  accountRole: string;
  phone: string;
  email: string;
  districtId: number | null;
  districtName: string | null;
  zoneId: number | null;
  zoneName: string | null;
  locationVerifiedAt: string | null;
  openInvoiceCount: number;
  balance: number;
}

export interface LocationAuditItem {
  id: number;
  customerId: number;
  schoolName: string;
  previousDistrictId: number | null;
  previousDistrictName: string | null;
  newDistrictId: number | null;
  newDistrictName: string | null;
  previousZoneId: number | null;
  previousZoneName: string | null;
  newZoneId: number | null;
  newZoneName: string | null;
  action: string;
  reason: string | null;
  actorUsername: string | null;
  createdAt: string;
}

export const schoolLocationsApi = {
  async listDistricts(includeInactive = true): Promise<SchoolDistrictItem[]> {
    const res = await requestJson<{ districts: SchoolDistrictItem[] }>(
      `/api/school-locations/districts?includeInactive=${includeInactive ? 'true' : 'false'}`
    );
    return res.districts;
  },
  async createDistrict(payload: { code?: string; name: string; region?: string; notes?: string }) {
    const res = await requestJson<{ district: SchoolDistrictItem }>('/api/school-locations/districts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.district;
  },
  async updateDistrict(
    id: number,
    payload: { code?: string; name?: string; region?: string | null; notes?: string | null; isActive?: boolean }
  ) {
    const res = await requestJson<{ district: SchoolDistrictItem }>(`/api/school-locations/districts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return res.district;
  },
  async deleteDistrict(id: number) {
    return requestJson<{ deleted: boolean }>(`/api/school-locations/districts/${id}`, { method: 'DELETE' });
  },

  async listZones(options: { districtId?: number | null; includeInactive?: boolean } = {}): Promise<SchoolZoneItem[]> {
    const qs = new URLSearchParams();
    if (options.districtId) qs.set('districtId', String(options.districtId));
    qs.set('includeInactive', options.includeInactive === false ? 'false' : 'true');
    const res = await requestJson<{ zones: SchoolZoneItem[] }>(`/api/school-locations/zones?${qs.toString()}`);
    return res.zones;
  },
  async createZone(payload: { districtId: number; code?: string; name: string; notes?: string }) {
    const res = await requestJson<{ zone: SchoolZoneItem }>('/api/school-locations/zones', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.zone;
  },
  async updateZone(
    id: number,
    payload: { districtId?: number; code?: string; name?: string; notes?: string | null; isActive?: boolean }
  ) {
    const res = await requestJson<{ zone: SchoolZoneItem }>(`/api/school-locations/zones/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return res.zone;
  },
  async deleteZone(id: number) {
    return requestJson<{ deleted: boolean }>(`/api/school-locations/zones/${id}`, { method: 'DELETE' });
  },

  async listIncompleteSchools(): Promise<IncompleteSchoolItem[]> {
    const res = await requestJson<{ schools: IncompleteSchoolItem[] }>('/api/school-locations/incomplete-schools');
    return res.schools;
  },
  async assignSchoolLocation(
    customerId: number,
    payload: { districtId: number; zoneId: number; reason?: string }
  ) {
    return requestJson<{
      customerId: number;
      districtId: number;
      zoneId: number;
      locationVerifiedAt: string;
    }>(`/api/school-locations/schools/${customerId}/assign`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async listLocationAudit(customerId?: number): Promise<LocationAuditItem[]> {
    const qs = customerId ? `?customerId=${customerId}` : '';
    const res = await requestJson<{ audit: LocationAuditItem[] }>(`/api/school-locations/audit${qs}`);
    return res.audit;
  },
};
