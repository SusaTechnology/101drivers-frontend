// @ts-nocheck
import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useJsApiLoader } from '@react-google-maps/api';
import { GoogleMap, Marker, Circle, Polygon } from '@react-google-maps/api';
import { GOOGLE_MAPS_LIBRARIES, GOOGLE_MAPS_SCRIPT_ID } from '@/lib/google-maps-config';
import {
  MapPin,
  ArrowLeft,
  Trash2,
  Edit3,
  Power,
  PowerOff,
  Info,
  Loader2,
  CheckCircle,
  AlertTriangle,
  LocateFixed,
  Save,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useAdminServiceDistricts,
  useCreateServiceDistrict,
  useUpdateServiceDistrict,
  useDeleteServiceDistrict,
  geoJsonToPaths,
  type ServiceDistrict,
} from '@/hooks/useAdminServiceDistricts';

const MILES_TO_METERS = 1609.344;
const CIRCLE_SEGMENTS = 24;
const CA_DEFAULT_CENTER = { lat: 33.94, lng: -118.4 };

/** Convert a center + radius (miles) into a GeoJSON polygon (24-segment circle). */
function circleToGeoJson(
  center: { lat: number; lng: number },
  radiusMiles: number,
  name: string,
): any {
  const radiusMeters = radiusMiles * MILES_TO_METERS;
  const coords: [number, number][] = [];
  for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
    const heading = (i * 360) / CIRCLE_SEGMENTS;
    const p = window.google.maps.geometry.spherical.computeOffset(
      new window.google.maps.LatLng(center.lat, center.lng),
      radiusMeters,
      heading,
    );
    coords.push([p.lng(), p.lat()]);
  }
  coords.push(coords[0]); // close the ring
  return {
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [coords] },
    properties: { type: 'pickup_zone', shape: 'circle', radiusMiles, label: name },
  };
}

/** Recover center + approximate radius from a stored (circle) GeoJSON polygon. */
function polygonToCenterRadius(geoJson: any): {
  center: { lat: number; lng: number } | null;
  radiusMiles: number;
} {
  try {
    const ring: [number, number][] = geoJson?.geometry?.coordinates?.[0] || [];
    const pts = ring.length > 1 ? ring.slice(0, -1) : ring; // drop closing point
    if (pts.length === 0) return { center: null, radiusMiles: 10 };
    const lat = pts.reduce((s, c) => s + c[1], 0) / pts.length;
    const lng = pts.reduce((s, c) => s + c[0], 0) / pts.length;
    const spherical = window.google.maps.geometry.spherical;
    const total = pts.reduce(
      (s, c) =>
        s +
        spherical.computeDistanceBetween(
          new window.google.maps.LatLng(lat, lng),
          new window.google.maps.LatLng(c[1], c[0]),
        ),
      0,
    );
    const radiusMeters = total / pts.length;
    return {
      center: { lat, lng },
      radiusMiles: Math.min(60, Math.max(1, Math.round((radiusMeters / MILES_TO_METERS) * 10) / 10)),
    };
  } catch {
    return { center: null, radiusMiles: 10 };
  }
}

/** Auto-suggest a short uppercase code from the area name. */
function suggestCode(name: string): string {
  const letters = name.replace(/[^a-zA-Z]/g, '').toUpperCase();
  return letters.slice(0, 5) || '';
}

function zoomForRadius(radiusMiles: number): number {
  if (radiusMiles <= 3) return 13;
  if (radiusMiles <= 6) return 12;
  if (radiusMiles <= 12) return 11;
  if (radiusMiles <= 25) return 10;
  return 9;
}

export default function AdminServiceAreaPage() {
  const navigate = useNavigate();
  const [mounted, setMounted] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [districtToDelete, setDistrictToDelete] = useState<ServiceDistrict | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    setMounted(true);
  }, []);

  // Data hooks — same persistence endpoints as the district editor
  const { districts, isLoading, refetch } = useAdminServiceDistricts();
  const createDistrict = useCreateServiceDistrict({
    onSuccess: () => {
      toast.success('Service area created', { description: 'The area has been saved.' });
      resetEditor();
      refetch();
    },
    onError: (error: Error) => {
      toast.error('Failed to create service area', { description: error.message });
    },
  });
  const updateDistrict = useUpdateServiceDistrict({
    onSuccess: () => {
      toast.success('Service area updated', { description: 'Changes have been saved.' });
      resetEditor();
      refetch();
    },
    onError: (error: Error) => {
      toast.error('Failed to update service area', { description: error.message });
    },
  });
  const deleteDistrict = useDeleteServiceDistrict({
    onSuccess: () => {
      toast.success('Service area deleted');
      setDeleteDialogOpen(false);
      setDistrictToDelete(null);
      refetch();
    },
    onError: (error: Error) => {
      toast.error('Failed to delete service area', { description: error.message });
    },
  });

  // Google Maps
  const { isLoaded } = useJsApiLoader({
    id: GOOGLE_MAPS_SCRIPT_ID,
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
    libraries: GOOGLE_MAPS_LIBRARIES,
  });

  // Editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [center, setCenter] = useState<{ lat: number; lng: number } | null>(null);
  const [radiusMiles, setRadiusMiles] = useState(10);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [active, setActive] = useState(true);
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number }>(CA_DEFAULT_CENTER);
  const [zoom, setZoom] = useState(10);

  const resetEditor = useCallback(() => {
    setEditingId(null);
    setCenter(null);
    setRadiusMiles(10);
    setName('');
    setCode('');
    setActive(true);
    setZoom(10);
  }, []);

  const handleMapClick = useCallback(
    (e: google.maps.MapMouseEvent) => {
      if (!e.latLng) return;
      const lat = e.latLng.lat();
      const lng = e.latLng.lng();
      setCenter({ lat, lng });
      setMapCenter({ lat, lng });
    },
    [],
  );

  const startEdit = useCallback((district: ServiceDistrict) => {
    const { center: c, radiusMiles: r } = polygonToCenterRadius(district.geoJson);
    setEditingId(district.id);
    setName(district.name || '');
    setCode(district.code || '');
    setActive(district.active);
    setRadiusMiles(r);
    setCenter(c);
    if (c) {
      setMapCenter(c);
      setZoom(zoomForRadius(r));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleSave = useCallback(() => {
    if (!name.trim()) {
      toast.error('Name is required');
      return;
    }
    if (!code.trim()) {
      toast.error('Code is required', { description: 'Use a short uppercase code like LAX01.' });
      return;
    }
    if (!center) {
      toast.error('Set the center on the map', { description: 'Click the map to place the area center.' });
      return;
    }
    const geoJson = circleToGeoJson(center, radiusMiles, name.trim());
    if (editingId) {
      updateDistrict.mutate({
        id: editingId,
        data: { name: name.trim(), active, geoJson },
        pathParams: { id: editingId },
      });
    } else {
      createDistrict.mutate({ code: code.trim().toUpperCase(), name: name.trim(), active, geoJson });
    }
  }, [name, code, center, radiusMiles, active, editingId, createDistrict, updateDistrict]);

  const handleNameChange = (value: string) => {
    setName(value);
    // Only auto-suggest the code while creating and the code is untouched
    if (!editingId && !code) {
      setCode(suggestCode(value));
    }
  };

  const handleToggleActive = useCallback(
    (district: ServiceDistrict) => {
      updateDistrict.mutate({
        id: district.id,
        data: { active: !district.active },
        pathParams: { id: district.id },
      });
    },
    [updateDistrict],
  );

  const handleDeleteClick = useCallback((district: ServiceDistrict) => {
    setDistrictToDelete(district);
    setDeleteDialogOpen(true);
  }, []);

  const confirmDelete = useCallback(() => {
    if (!districtToDelete) return;
    deleteDistrict.mutate({ id: districtToDelete.id, pathParams: { id: districtToDelete.id } });
  }, [districtToDelete, deleteDistrict]);

  const filteredDistricts = districts.filter(
    (d) =>
      d.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      d.code?.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  const activeCount = districts.filter((d) => d.active).length;
  const isSaving = createDistrict.isPending || updateDistrict.isPending;

  return (
    <div className="min-h-screen bg-background-light dark:bg-background-dark font-sans antialiased text-slate-900 dark:text-white">
      {/* Header */}
      <header className="sticky top-0 z-50 bg-white/85 dark:bg-slate-950/85 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-14 lg:h-16 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Button
              variant="ghost"
              size="icon"
              className="rounded-xl"
              onClick={() => navigate({ to: '/admin-config' })}
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <h1 className="text-lg font-black flex items-center gap-2">
                <LocateFixed className="h-5 w-5 text-primary" />
                Service Areas
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Badge variant="outline" className="hidden sm:flex">
              <CheckCircle className="w-3 h-3 text-emerald-500 mr-1" />
              {activeCount} active
            </Badge>
            <Badge variant="outline" className="hidden sm:flex text-slate-400">
              {districts.length} total
            </Badge>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div className="max-w-[1440px] mx-auto px-6 lg:px-8 py-6 lg:py-8">
        {/* Info banner */}
        <div className="flex items-start gap-3 p-4 bg-blue-50 dark:bg-blue-900/10 rounded-2xl border border-blue-100 dark:border-blue-900/30 mb-6">
          <Info className="h-4 w-4 text-blue-500 shrink-0 mt-0.5" />
          <div className="text-xs text-blue-800 dark:text-blue-200 leading-relaxed">
            <strong>Quick zones:</strong> Click the map to set the center of a service area, set its
            radius, then save. Use this for simple circular coverage — for hand-drawn polygon
            zones use the Service Districts editor. Areas saved here appear in the same list and
            feed checks as districts.
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          {/* MAP */}
          <Card className="border-slate-200 dark:border-slate-800 overflow-hidden">
            <CardContent className="p-0">
              <div className="h-[340px] sm:h-[420px] lg:h-[520px]">
                {!isLoaded ? (
                  <div className="h-full flex items-center justify-center bg-slate-50 dark:bg-slate-950">
                    <div className="text-center">
                      <Loader2 className="h-8 w-8 text-primary animate-spin mx-auto" />
                      <p className="text-sm text-slate-500 mt-3">Loading Google Maps...</p>
                    </div>
                  </div>
                ) : (
                  <GoogleMap
                    mapContainerStyle={{ width: '100%', height: '100%' }}
                    center={mapCenter}
                    zoom={zoom}
                    onClick={handleMapClick}
                    options={{ streetViewControl: false, mapTypeControl: false, fullscreenControl: false }}
                  >
                    {/* Existing areas */}
                    {districts
                      .filter((d) => d.id !== editingId)
                      .map((d) => {
                        const paths = geoJsonToPaths(d.geoJson);
                        if (paths.length === 0) return null;
                        return (
                          <Polygon
                            key={d.id}
                            paths={paths}
                            options={{
                              fillColor: d.active ? '#10b981' : '#94a3b8',
                              fillOpacity: 0.15,
                              strokeColor: d.active ? '#10b981' : '#94a3b8',
                              strokeWeight: 2,
                              clickable: false,
                            }}
                          />
                        );
                      })}

                    {/* Draft circle */}
                    {center && (
                      <>
                        <Marker position={center} />
                        <Circle
                          center={center}
                          radius={radiusMiles * MILES_TO_METERS}
                          options={{
                            fillColor: editingId ? '#f59e0b' : '#3b82f6',
                            fillOpacity: 0.15,
                            strokeColor: editingId ? '#f59e0b' : '#3b82f6',
                            strokeWeight: 2,
                            clickable: false,
                          }}
                        />
                      </>
                    )}
                  </GoogleMap>
                )}
              </div>
            </CardContent>
          </Card>

          {/* EDITOR */}
          <Card className="border-slate-200 dark:border-slate-800">
            <CardContent className="p-6 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-black text-slate-900 dark:text-white">
                  {editingId ? 'Edit Service Area' : 'New Service Area'}
                </h2>
                {editingId && (
                  <Button variant="outline" size="sm" className="rounded-xl text-xs font-bold" onClick={resetEditor}>
                    Cancel editing
                  </Button>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="area-name" className="text-xs font-extrabold text-slate-500 uppercase tracking-widest">
                  Area name
                </Label>
                <Input
                  id="area-name"
                  value={name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="e.g. Los Angeles Metro"
                  className="h-11 rounded-xl"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="area-code" className="text-xs font-extrabold text-slate-500 uppercase tracking-widest">
                    Code
                  </Label>
                  <Input
                    id="area-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    placeholder="LAX01"
                    className="h-11 rounded-xl font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-extrabold text-slate-500 uppercase tracking-widest">
                    Active
                  </Label>
                  <div className="h-11 flex items-center">
                    <Switch checked={active} onCheckedChange={setActive} id="area-active" />
                    <span className="ml-3 text-sm font-bold text-slate-600 dark:text-slate-300">
                      {active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="area-radius" className="text-xs font-extrabold text-slate-500 uppercase tracking-widest">
                    Radius
                  </Label>
                  <span className="text-sm font-black text-primary">{radiusMiles} miles</span>
                </div>
                <input
                  id="area-radius"
                  type="range"
                  min={1}
                  max={60}
                  step={1}
                  value={radiusMiles}
                  onChange={(e) => {
                    const r = Number(e.target.value);
                    setRadiusMiles(r);
                    setZoom(zoomForRadius(r));
                  }}
                  className="w-full accent-[#D6FF3E]"
                />
                <p className="text-[11px] text-slate-400">
                  {center
                    ? `Center: ${center.lat.toFixed(5)}, ${center.lng.toFixed(5)}`
                    : 'Click the map to set the center of the area.'}
                </p>
              </div>

              <Button
                onClick={handleSave}
                disabled={isSaving || !name.trim() || !code.trim() || !center}
                className="w-full h-12 rounded-2xl font-black bg-primary hover:bg-primary/90 text-slate-950 disabled:opacity-50"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <Save className="w-4 h-4 mr-2" />
                )}
                {editingId ? 'Update Service Area' : 'Save Service Area'}
              </Button>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Saving writes the area as a circular zone to the same service area list used by the
                district editor, driver preferences and pickup checks — changes apply everywhere.
              </p>
            </CardContent>
          </Card>
        </div>

        {/* LIST */}
        <div className="flex items-center justify-between gap-4 mb-3">
          <h2 className="text-sm font-black uppercase tracking-wide text-slate-500 dark:text-slate-400">
            All Service Areas ({districts.length})
          </h2>
          <Input
            type="text"
            placeholder="Search by name or code..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="max-w-xs h-9 rounded-xl"
          />
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-6 w-6 text-primary animate-spin" />
          </div>
        ) : filteredDistricts.length === 0 ? (
          <Card className="border-slate-200 dark:border-slate-800">
            <CardContent className="p-10 text-center">
              <MapPin className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-500 dark:text-slate-400 mt-3">
                {searchQuery ? 'No areas match your search.' : 'No service areas yet.'}
              </p>
              {!searchQuery && (
                <p className="text-xs text-slate-400 mt-1">
                  Click the map above to set a center and save your first area.
                </p>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {filteredDistricts.map((district) => (
              <Card
                key={district.id}
                className={cn(
                  'border transition',
                  district.active
                    ? 'border-emerald-200 dark:border-emerald-900/40'
                    : 'border-slate-200 dark:border-slate-800 opacity-60',
                )}
              >
                <CardContent className="p-4 sm:p-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div
                        className={cn(
                          'w-10 h-10 rounded-xl flex items-center justify-center shrink-0',
                          district.active
                            ? 'bg-emerald-50 dark:bg-emerald-900/15'
                            : 'bg-slate-100 dark:bg-slate-800',
                        )}
                      >
                        <MapPin
                          className={cn(
                            'h-5 w-5',
                            district.active ? 'text-emerald-500' : 'text-slate-400',
                          )}
                        />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                            {district.name}
                          </h3>
                          <Badge
                            variant="outline"
                            className="text-[9px] font-mono font-bold uppercase"
                          >
                            {district.code}
                          </Badge>
                          <Badge
                            className={cn(
                              'text-[9px] font-black',
                              district.active
                                ? 'bg-emerald-50 dark:bg-emerald-900/15 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700',
                            )}
                          >
                            {district.active ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1">
                          {(() => {
                            try {
                              const { radiusMiles } = polygonToCenterRadius(district.geoJson);
                              return `~${radiusMiles} mi radius • Created ${new Date(district.createdAt).toLocaleDateString()}`;
                            } catch {
                              return `Created ${new Date(district.createdAt).toLocaleDateString()}`;
                            }
                          })()}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 sm:shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleToggleActive(district)}
                        className="rounded-xl text-xs font-bold gap-1.5"
                      >
                        {district.active ? (
                          <>
                            <PowerOff className="h-3.5 w-3.5" />
                            Deactivate
                          </>
                        ) : (
                          <>
                            <Power className="h-3.5 w-3.5" />
                            Activate
                          </>
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => startEdit(district)}
                        className="rounded-xl text-xs font-bold gap-1.5"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleDeleteClick(district)}
                        className="rounded-xl text-xs font-bold gap-1.5 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* Delete Confirmation Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-red-500" />
              Delete Service Area
            </DialogTitle>
            <DialogDescription>
              This action cannot be undone. The area polygon and all associated
              driver preferences will be permanently removed.
            </DialogDescription>
          </DialogHeader>

          {districtToDelete && (
            <div className="p-4 bg-slate-50 dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <MapPin className="h-5 w-5 text-red-400 shrink-0" />
                <div>
                  <p className="font-extrabold text-sm">{districtToDelete.name}</p>
                  <p className="text-xs text-slate-400 font-mono">{districtToDelete.code}</p>
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setDeleteDialogOpen(false);
                setDistrictToDelete(null);
              }}
              className="rounded-xl font-bold"
            >
              Cancel
            </Button>
            <Button
              onClick={confirmDelete}
              disabled={deleteDistrict.isPending}
              className="rounded-xl font-bold bg-red-500 hover:bg-red-600 text-white"
            >
              {deleteDistrict.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Delete Area
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
