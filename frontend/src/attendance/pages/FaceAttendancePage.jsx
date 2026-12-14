import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { api } from '../../api/client.js';
import { attendancePath, fetchFirmFaceDescriptors, recordAttendanceEvent, sortFirmsOrder, getDefaultFirmId, setStoredAttendanceFirm } from '../services/adminApi.js';
import { loadFaceModels, detectAndRecognizeFaces } from '../services/faceModelLoader.js';
import { captureLocation } from '../services/captureLocation.js';
import { capturePunchFrame } from '../services/capturePunchFrame.js';
import TransferModal from '../components/TransferModal.jsx';

// Subtle audio feedback using Web Audio API (no external asset needed)
function playBeep(type = 'success') {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === 'success') {
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.1); // A5
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.35);
    } else {
      osc.frequency.setValueAtTime(300, ctx.currentTime);
      osc.frequency.setValueAtTime(200, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.3);
    }
  } catch (e) {
    // AudioContext might be blocked before user interaction; ignore silently
  }
}

export default function FaceAttendancePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryFirmId = searchParams.get('firmId') || searchParams.get('firm') || '';
  const queryDate = searchParams.get('date') || '';

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const loopRef = useRef(null);
  const processingRef = useRef(false);
  const lastUnknownRef = useRef(0);
  const matchConsensusRef = useRef({ workerId: null, count: 0, lastSeen: 0 });
  const nextTimeoutRef = useRef(null);

  const [firms, setFirms] = useState([]);
  const [selectedFirmId, setSelectedFirmId] = useState(queryFirmId);
  const [enrolledWorkers, setEnrolledWorkers] = useState([]);
  const [loadingWorkers, setLoadingWorkers] = useState(false);

  const [mode, setMode] = useState('DUTY_IN'); // 'DUTY_IN' | 'LUNCH_OUT' | 'LUNCH_IN' | 'DUTY_OUT'
  const [facingMode, setFacingMode] = useState('environment');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const todayString = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const [attendanceDate, setAttendanceDate] = useState(queryDate || todayString);
  const [statusPill, setStatusPill] = useState('Initializing Face Scanner...');
  const [activeResult, setActiveResult] = useState(null); // { type: 'SUCCESS' | 'DUPLICATE' | 'DOUBLE_DUTY_CONFIRM' | 'ERROR', data, message }
  const [confirmingDoubleDuty, setConfirmingDoubleDuty] = useState(false);
  const [locationStatus, setLocationStatus] = useState('ACQUIRING'); // 'ACQUIRING' | 'CAPTURED' | 'PERMISSION_DENIED' | 'UNAVAILABLE' | 'TIMEOUT'
  const [locationDetails, setLocationDetails] = useState(null);
  const latestLocationRef = useRef(null);
  const watchIdRef = useRef(null);
  const recentlyDismissedRef = useRef({ workerId: null, until: 0 });
  const [showTransferModal, setShowTransferModal] = useState(false);

  // 1. Determine firms available to user (Raghav first, Sanjana second, Office last)
  useEffect(() => {
    api(attendancePath('firms'))
      .then(({ firms: list = [] }) => {
        const sorted = sortFirmsOrder(list);
        setFirms(sorted);
        setSelectedFirmId((prev) => getDefaultFirmId(sorted, queryFirmId || prev));
      })
      .catch(() => {
        const fallback = sortFirmsOrder(user?.firms || []);
        setFirms(fallback);
        setSelectedFirmId((prev) => getDefaultFirmId(fallback, queryFirmId || prev));
      });
  }, [user, queryFirmId]);

  // 2. Load face descriptors whenever firm changes
  useEffect(() => {
    if (!selectedFirmId) return;

    let mounted = true;
    async function loadDescriptors() {
      setLoadingWorkers(true);
      setEnrolledWorkers([]);
      try {
        const res = await fetchFirmFaceDescriptors(selectedFirmId);
        if (mounted) {
          setEnrolledWorkers(res.descriptors || []);
          setStatusPill(`Loaded ${res.total || 0} enrolled faces for this firm.`);
        }
      } catch (err) {
        console.error('Failed to load descriptors:', err);
        if (mounted) setStatusPill('Could not sync face profiles. Check connection.');
      } finally {
        if (mounted) setLoadingWorkers(false);
      }
    }

    loadDescriptors();
    return () => {
      mounted = false;
    };
  }, [selectedFirmId]);

  // Proactive Location Acquisition & Continuous GPS Tracking
  const requestLocation = async () => {
    setLocationStatus('ACQUIRING');
    try {
      const loc = await captureLocation({ timeoutMs: 2500, preferCache: true });
      latestLocationRef.current = loc;
      setLocationStatus(loc.status);
      if (loc.status === 'CAPTURED') {
        setLocationDetails({ accuracy: Math.round(loc.accuracyMetres || 0), lat: loc.latitude, lon: loc.longitude });
      }
    } catch {
      setLocationStatus('UNAVAILABLE');
    }
  };

  useEffect(() => {
    requestLocation();

    if (globalThis.navigator?.geolocation?.watchPosition) {
      try {
        watchIdRef.current = navigator.geolocation.watchPosition(
          (position) => {
            const { latitude, longitude, accuracy } = position.coords || {};
            const timestamp = new Date(position.timestamp);
            if ([latitude, longitude, accuracy].every((v) => typeof v === 'number' && Number.isFinite(v))) {
              const freshLoc = {
                status: 'CAPTURED',
                latitude,
                longitude,
                accuracyMetres: accuracy,
                capturedAt: timestamp.toISOString(),
              };
              latestLocationRef.current = freshLoc;
              try {
                sessionStorage.setItem('last_known_attendance_loc', JSON.stringify(freshLoc));
              } catch {}
              setLocationStatus('CAPTURED');
              setLocationDetails({ accuracy: Math.round(accuracy), lat: latitude, lon: longitude });
            }
          },
          (error) => {
            const mapped = ({ 1: 'PERMISSION_DENIED', 2: 'UNAVAILABLE', 3: 'TIMEOUT' })[error?.code] || 'UNAVAILABLE';
            if (!latestLocationRef.current || latestLocationRef.current.status !== 'CAPTURED') {
              setLocationStatus(mapped);
            }
          },
          { enableHighAccuracy: true, maximumAge: 30000, timeout: 8000 }
        );
      } catch {}
    }

    return () => {
      if (watchIdRef.current !== null && globalThis.navigator?.geolocation?.clearWatch) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  // 3. Start Camera and Face Detection Loop
  useEffect(() => {
    let mounted = true;

    async function init() {
      try {
        setStatusPill('Loading neural vision models...');
        await loadFaceModels();
        if (!mounted) return;
        await startCamera(facingMode);
      } catch (err) {
        if (!mounted) return;
        setCameraError(err.message || 'Failed to initialize models.');
      }
    }

    init();

    return () => {
      mounted = false;
      stopCamera();
      if (loopRef.current) cancelAnimationFrame(loopRef.current);
      if (nextTimeoutRef.current) clearTimeout(nextTimeoutRef.current);
    };
  }, []);

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  async function startCamera(mode) {
    stopCamera();
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: mode,
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current.play();
          setCameraActive(true);
          setStatusPill('Ready · Scanning face...');
        };
      }
    } catch (err) {
      console.error('Camera access failed:', err);
      setCameraError('Camera access required for face attendance. Please enable camera in browser settings.');
    }
  }

  function toggleCamera() {
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextMode);
    startCamera(nextMode);
  }

  // Controlled transition: Resume scanner for the next worker
  function handleNextWorker() {
    if (nextTimeoutRef.current) {
      clearTimeout(nextTimeoutRef.current);
      nextTimeoutRef.current = null;
    }
    if (
      activeResult?.workerId &&
      ['DOUBLE_DUTY_CONFIRM', 'DUPLICATE'].includes(activeResult.type)
    ) {
      recentlyDismissedRef.current = {
        workerId: String(activeResult.workerId),
        until: Date.now() + 5000,
      };
    }
    matchConsensusRef.current = { workerId: null, count: 0, lastSeen: 0 };
    lastUnknownRef.current = Date.now();
    setActiveResult(null);
    setStatusPill('Ready · Scanning face...');
    processingRef.current = false;
  }

  // Handle detected face that is not registered/enrolled
  function handleUnknownFace() {
    const now = Date.now();
    if (now - lastUnknownRef.current < 3500 || processingRef.current) return;
    lastUnknownRef.current = now;
    processingRef.current = true;
    playBeep('error');
    setActiveResult({
      type: 'UNKNOWN',
      title: 'UNKNOWN',
      message: 'No matching face found. Face the camera in good light and check that the correct firm is selected.',
    });
    setStatusPill('⚠️ Face not matched · Tap Try Again / Next Person');
  }

  // Continuous scanner recognition loop
  useEffect(() => {
    if (!cameraActive || loadingWorkers || enrolledWorkers.length === 0) return;
    let cancelled = false;
    let lastScanTime = 0;

    async function scan(timestamp) {
      if (cancelled) return;
      if (!videoRef.current || videoRef.current.paused || videoRef.current.ended) {
        loopRef.current = requestAnimationFrame(scan);
        return;
      }

      // Scan every 160ms (~6 FPS) if not actively submitting an attendance transaction, no modal, and no active result
      if (timestamp - lastScanTime > 160 && !processingRef.current && !activeResult && !showTransferModal) {
        lastScanTime = timestamp;

        try {
          const { faces, bestMatch, ambiguousMatch } = await detectAndRecognizeFaces(
            videoRef.current,
            enrolledWorkers,
            0.40
          );
          // Discard frames from an old firm, date, mode, or stopped camera.
          if (cancelled) return;

          if (faces.length === 0) {
            matchConsensusRef.current = { workerId: null, count: 0, lastSeen: 0 };
            if (!activeResult) setStatusPill('Position face in camera view');
          } else if (bestMatch) {
            const now = Date.now();
            const candidateWorkerId = String(bestMatch.worker.workerId);

            // High-confidence shortcut: if distance is ultra clear (<= 0.33) and safely separated from any other worker (margin >= 0.08),
            // trigger instant single-frame recognition. Otherwise (borderline / close matches like Gyanu vs Sumit), require 2 consecutive frames!
            const isHighConfidenceSingleFrame =
              bestMatch.distance <= 0.33 &&
              (typeof bestMatch.margin !== 'number' || bestMatch.margin >= 0.08);

            if (
              matchConsensusRef.current.workerId === candidateWorkerId &&
              now - matchConsensusRef.current.lastSeen < 1200
            ) {
              matchConsensusRef.current.count += 1;
              matchConsensusRef.current.lastSeen = now;
            } else {
              matchConsensusRef.current = {
                workerId: candidateWorkerId,
                count: isHighConfidenceSingleFrame ? 2 : 1,
                lastSeen: now,
              };
            }

            if (matchConsensusRef.current.count >= 2) {
              // Confirmed genuine match!
              matchConsensusRef.current = { workerId: null, count: 0, lastSeen: 0 };
              await handleRecognizedWorker(bestMatch.worker);
            } else {
              setStatusPill(`Verifying: ${bestMatch.worker.fullName}... hold still`);
            }
          } else if (ambiguousMatch) {
            // Two enrolled workers have very similar face distances!
            // Reject to avoid marking the wrong person's attendance.
            matchConsensusRef.current = { workerId: null, count: 0, lastSeen: 0 };
            setStatusPill('⚠️ Similar face detected · Look directly into camera');
          } else {
            // Face detected but distance > 0.40 (Not matched to any registered worker)
            matchConsensusRef.current = { workerId: null, count: 0, lastSeen: 0 };
            handleUnknownFace();
          }
        } catch (e) {
          // Catch frame errors gracefully
        }

      }

      if (!cancelled) loopRef.current = requestAnimationFrame(scan);
    }

    loopRef.current = requestAnimationFrame(scan);
    return () => {
      cancelled = true;
      cancelAnimationFrame(loopRef.current);
    };
  }, [cameraActive, loadingWorkers, enrolledWorkers, selectedFirmId, attendanceDate, mode, activeResult, showTransferModal]);

  // Handle recognized worker: capture location and post to backend attendance service
  async function handleRecognizedWorker(worker) {
    if (processingRef.current) return;
    const wid = String(worker.workerId || worker._id || '');
    if (
      recentlyDismissedRef.current.workerId === wid &&
      Date.now() < recentlyDismissedRef.current.until
    ) {
      return;
    }
    processingRef.current = true;

    setStatusPill(`⚡ Marking Attendance: ${worker.fullName}...`);
    const punchPhoto = capturePunchFrame(videoRef.current);

    try {
      // 1. Resolve Location: must be live fresh location (< 10 min) for fast punch; re-queries satellite if cache expired
      let loc = latestLocationRef.current;
      const isLiveFresh = loc && loc.status === 'CAPTURED' && loc.capturedAt &&
        (Date.now() - new Date(loc.capturedAt).getTime() < 10 * 60 * 1000);

      if (!isLiveFresh) {
        try {
          // Acquire fresh device GPS from satellite when 10 min cache window expires
          loc = await captureLocation({ timeoutMs: 3000, preferCache: false });
          if (loc?.status === 'CAPTURED') {
            latestLocationRef.current = loc;
          }
        } catch {
          loc = latestLocationRef.current || { status: 'UNAVAILABLE' };
        }
      }

      // 2. Call unified backend attendance service
      const payload = {
        workerId: worker.workerId,
        eventType: mode, // 'AUTO' | 'DUTY_IN' | 'DUTY_OUT'
        source: 'FACE',
        location: loc,
        date: attendanceDate,
        ...(punchPhoto ? { punchPhoto } : {}),
      };

      const res = await recordAttendanceEvent(payload);

      // Play success chime!
      playBeep('success');

      setActiveResult({
        type: 'SUCCESS',
        event: res.event,
        session: res.session,
        workedDuration: res.workedDuration,
        workerId: res.event?.workerId || worker.workerId || worker._id,
        workerName: res.event?.workerNameSnapshot || worker.fullName,
        workerCode: res.event?.workerCodeSnapshot || worker.workerCode,
        message: res.message,
      });

      // Pause scanning: user/operator presses "Next Person" (never auto-resumes until clicked)
      if (nextTimeoutRef.current) {
        clearTimeout(nextTimeoutRef.current);
        nextTimeoutRef.current = null;
      }
    } catch (err) {
      playBeep('error');
      console.warn('Attendance scan error:', err);

      if (
        err.code === 'DOUBLE_DUTY_CONFIRM_REQUIRED' ||
        err.message?.includes('Confirm Double Duty to start Session 2')
      ) {
        setActiveResult({
          type: 'DOUBLE_DUTY_CONFIRM',
          workerName: worker.fullName,
          workerCode: worker.workerCode,
          workerId: worker.workerId || worker._id,
          worker,
          message: err.message,
          pendingPayload: {
            workerId: worker.workerId,
            eventType: mode,
            source: 'FACE',
            location: latestLocationRef.current || { status: 'UNAVAILABLE' },
            date: attendanceDate,
            ...(punchPhoto ? { punchPhoto } : {}),
          },
        });
        if (nextTimeoutRef.current) {
          clearTimeout(nextTimeoutRef.current);
          nextTimeoutRef.current = null;
        }
        return;
      }

      const isDuplicate =
        err.message &&
        (err.message.toLowerCase().includes('duplicate') ||
          err.message.toLowerCase().includes('2 times not allowed') ||
          err.message.toLowerCase().includes('already marked') ||
          err.message.toLowerCase().includes('already checked') ||
          err.message.toLowerCase().includes('already completed'));
      const isGeofence =
        err.message &&
        (err.message.toLowerCase().includes('boundary') ||
          err.message.toLowerCase().includes('location access') ||
          err.message.toLowerCase().includes('location permission') ||
          err.message.toLowerCase().includes('gps') ||
          err.message.toLowerCase().includes('outside farm'));
      setActiveResult({
        type: isDuplicate ? 'DUPLICATE' : (isGeofence ? 'GEOFENCE' : 'ERROR'),
        workerName: worker.fullName,
        workerCode: worker.workerCode,
        workerId: worker.workerId || worker._id,
        worker: worker,
        message: err.message || 'Unable to record attendance.',
      });

      // Keep warning card displayed until operator explicitly clicks Continue / Next Person
      if (nextTimeoutRef.current) {
        clearTimeout(nextTimeoutRef.current);
        nextTimeoutRef.current = null;
      }
    }
  }

  async function handleConfirmDoubleDuty() {
    if (!activeResult?.pendingPayload || confirmingDoubleDuty) return;
    setConfirmingDoubleDuty(true);
    try {
      const res = await recordAttendanceEvent({
        ...activeResult.pendingPayload,
        confirmDoubleDuty: true,
      });
      playBeep('success');
      setActiveResult({
        type: 'SUCCESS',
        event: res.event,
        session: res.session,
        workedDuration: res.workedDuration,
        workerId: res.event?.workerId || activeResult.workerId,
        workerName: res.event?.workerNameSnapshot || activeResult.workerName,
        workerCode: res.event?.workerCodeSnapshot || activeResult.workerCode,
        message: res.message,
      });
    } catch (err) {
      playBeep('error');
      setActiveResult({
        type: 'ERROR',
        workerName: activeResult.workerName,
        workerCode: activeResult.workerCode,
        workerId: activeResult.workerId,
        worker: activeResult.worker,
        message: err.message || 'Unable to start Session 2.',
      });
    } finally {
      setConfirmingDoubleDuty(false);
    }
  }

  return (
    <div className="attendance-page attendance-scanner relative flex min-h-screen flex-col bg-slate-950 text-white font-sans">
      {/* Top Navbar */}
      <header className="flex items-center justify-between gap-1.5 border-b border-slate-800 bg-slate-900/95 px-2.5 py-2 sm:px-4 sm:py-3 backdrop-blur-md">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/reports/attendance'))}
            className="flex min-h-[36px] sm:min-h-[42px] items-center rounded-xl border border-slate-700 bg-slate-800 px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition shrink-0 cursor-pointer"
          >
            ← <span className="hidden xs:inline ml-1">Exit Scanner</span><span className="xs:hidden ml-1">Exit</span>
          </button>
          <div className="min-w-0">
            <h1 className="text-xs sm:text-sm font-bold tracking-wide uppercase text-emerald-400 truncate">
              Face Attendance
            </h1>
            <p className="text-[10px] sm:text-[11px] text-slate-400 truncate hidden xs:block">Raghav Farms Live Scanner</p>
          </div>
        </div>

        {/* Firm selector & Location badge */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {firms.length > 1 && (
            <select
              value={selectedFirmId}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedFirmId(val);
                setStoredAttendanceFirm(val);
              }}
              className="min-h-[34px] sm:min-h-[38px] rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-white cursor-pointer max-w-[110px] sm:max-w-[160px] truncate"
            >
              {firms.map((f) => (
                <option key={f._id || f} value={f._id || f}>
                  {f.name || f}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={requestLocation}
            title={`GPS Status: ${locationStatus}. Click to refresh.`}
            className={`flex min-h-[34px] sm:min-h-[38px] items-center gap-1.5 rounded-lg px-2 sm:px-2.5 py-1 text-[11px] font-medium transition cursor-pointer border ${
              locationStatus === 'CAPTURED'
                ? 'bg-emerald-950/40 border-emerald-800/80 text-emerald-300'
                : locationStatus === 'ACQUIRING'
                ? 'bg-amber-950/40 border-amber-800/80 text-amber-300 animate-pulse'
                : locationStatus === 'PERMISSION_DENIED'
                ? 'bg-rose-950/60 border-rose-800 text-rose-300'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-600'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                locationStatus === 'CAPTURED'
                  ? 'bg-emerald-400'
                  : locationStatus === 'ACQUIRING'
                  ? 'bg-amber-400'
                  : locationStatus === 'PERMISSION_DENIED'
                  ? 'bg-rose-400'
                  : 'bg-slate-400'
              }`}
            />
            <span className="hidden sm:inline">
              {locationStatus === 'CAPTURED'
                ? `GPS Active${locationDetails?.accuracy ? ` (±${locationDetails.accuracy}m)` : ''}`
                : locationStatus === 'ACQUIRING'
                ? 'Acquiring GPS...'
                : locationStatus === 'PERMISSION_DENIED'
                ? 'Location Blocked ⚠️'
                : 'Retry GPS'}
            </span>
            <span className="sm:hidden">
              {locationStatus === 'CAPTURED' ? 'GPS' : 'GPS ?'}
            </span>
          </button>
        </div>
      </header>

      {/* Attendance Date / Test Mode Selector */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 sm:px-6 py-1.5 sm:py-2 bg-slate-950/90 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-1.5 sm:gap-2">
          <label
            htmlFor="scanner-attendance-date"
            onClick={() => {
              try { document.getElementById('scanner-attendance-date')?.showPicker(); } catch {}
            }}
            className="text-slate-400 font-semibold text-[11px] flex items-center gap-1 cursor-pointer hover:text-slate-300 select-none shrink-0"
          >
            <span>📅</span>
            <span className="hidden xs:inline">Date:</span>
          </label>
          <input
            id="scanner-attendance-date"
            type="date"
            value={attendanceDate}
            onChange={(e) => setAttendanceDate(e.target.value)}
            onClick={(e) => {
              try { e.target.showPicker(); } catch {}
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                try { e.target.showPicker(); } catch {}
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-bold text-white focus:border-emerald-500 focus:outline-none cursor-pointer [color-scheme:dark]"
          />
          {attendanceDate !== todayString && (
            <button
              type="button"
              onClick={() => setAttendanceDate(todayString)}
              className="rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2 py-1 text-[10px] sm:text-[11px] font-medium text-slate-300 transition cursor-pointer whitespace-nowrap"
            >
              Today
            </button>
          )}
          {/* Transfer Worker Button - Just Adjacent to Date */}
          <button
            type="button"
            onClick={() => setShowTransferModal(true)}
            className="flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-950/70 hover:bg-cyan-900/90 active:scale-95 px-2 sm:px-2.5 py-1 text-[11px] font-bold text-cyan-300 hover:text-cyan-100 transition shadow-sm cursor-pointer whitespace-nowrap"
            title="Transfer worker to another shed or farm"
          >
            <span className="text-xs">⇄</span>
            <span>Transfer</span>
          </button>
        </div>

        {attendanceDate !== todayString ? (
          <div className="flex items-center gap-1 rounded-md bg-amber-500/20 border border-amber-500/40 px-2 sm:px-3 py-0.5 sm:py-1 text-[10px] sm:text-[11px] font-bold text-amber-300 animate-pulse">
            <span>⚡ Test Date:</span>
            <span className="font-mono underline">{attendanceDate}</span>
            <span className="font-normal text-amber-200/80 hidden md:inline">(Scans mark attendance for this date)</span>
          </div>
        ) : (
          <span className="text-[11px] font-medium text-slate-500 hidden sm:inline">
            Live Mode · {todayString}
          </span>
        )}
      </div>

      {/* Mode Selector Tabs - Shifted slightly below with clean breathing room */}
      <div className="w-full bg-slate-900/90 px-3 pt-3 pb-2.5 sm:py-3 border-b border-slate-800 flex justify-center">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5 w-full max-w-[310px] xs:max-w-[330px] sm:max-w-lg">
          {[
            { id: 'DUTY_IN', icon: '🟢', label: 'Duty IN', activeStyle: 'bg-emerald-600 border-emerald-400 text-white shadow-md shadow-emerald-950/40 ring-1 ring-emerald-400/50 font-extrabold' },
            { id: 'LUNCH_OUT', icon: '🍱', label: 'Lunch OUT', activeStyle: 'bg-amber-600 border-amber-400 text-white shadow-md shadow-amber-950/40 ring-1 ring-amber-400/50 font-extrabold' },
            { id: 'DUTY_OUT', icon: '🔴', label: 'Duty OUT', activeStyle: 'bg-rose-600 border-rose-400 text-white shadow-md shadow-rose-950/40 ring-1 ring-rose-400/50 font-extrabold' },
            { id: 'LUNCH_IN', icon: '🍽️', label: 'Lunch IN', activeStyle: 'bg-teal-600 border-teal-400 text-white shadow-md shadow-teal-950/40 ring-1 ring-teal-400/50 font-extrabold' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setMode(item.id)}
              className={`flex h-9 sm:h-9 items-center justify-center gap-1.5 rounded-xl px-2.5 text-[11.5px] sm:text-xs transition text-center cursor-pointer select-none whitespace-nowrap border active:scale-[0.98] ${
                mode === item.id
                  ? item.activeStyle
                  : 'bg-slate-800/90 border-slate-700/80 text-slate-300 hover:bg-slate-700/80 hover:text-white shadow-xs font-semibold'
              }`}
            >
              <span className="shrink-0 text-xs sm:text-sm leading-none">{item.icon}</span>
              <span className="leading-none tracking-tight">{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Scanner Viewport */}
      <main className="relative flex flex-1 flex-col items-center justify-center p-2 sm:p-4 overflow-hidden">
        {/* Location Status Alerts */}
        {locationStatus === 'PERMISSION_DENIED' && (
          <div className="mb-2 w-full max-w-md rounded-xl border border-rose-600/80 bg-rose-950/80 p-2 text-center text-xs text-rose-200 backdrop-blur-sm shadow-lg">
            <p className="font-bold text-rose-300">📍 Browser Location Permission Blocked</p>
            <p className="text-[11px] text-rose-200/90 mt-0.5">
              Click the padlock / sliders icon in your browser address bar and set <strong>Location → Allow</strong>, then tap Retry.
            </p>
            <button
              type="button"
              onClick={requestLocation}
              className="mt-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1 text-[11px] font-bold text-white shadow-xs transition cursor-pointer"
            >
              🔄 Retry Location Access
            </button>
          </div>
        )}
        {locationStatus === 'UNAVAILABLE' && (
          <div className="mb-2 w-full max-w-md rounded-xl border border-amber-600/60 bg-amber-950/70 p-2 text-center text-xs text-amber-200 backdrop-blur-sm shadow-md">
            <p className="font-bold text-amber-300">⚠️ GPS / Location Unavailable</p>
            <p className="text-[10.5px] text-amber-200/90 mt-0.5">
              Ensure device Location / GPS is turned ON in Windows/Phone settings, or connect to Wi-Fi.
            </p>
            <button
              type="button"
              onClick={requestLocation}
              className="mt-1 rounded-md bg-amber-700 hover:bg-amber-600 px-2.5 py-0.5 text-[10px] font-bold text-white shadow-2xs transition cursor-pointer"
            >
              🔄 Retry GPS
            </button>
          </div>
        )}

        {cameraError ? (
          <div className="max-w-md rounded-2xl border border-red-500/30 bg-red-950/40 p-6 text-center backdrop-blur-md">
            <span className="text-3xl">📷</span>
            <h2 className="mt-2 text-base font-bold text-red-200">Camera Permission Required</h2>
            <p className="mt-1 text-xs text-red-300">{cameraError}</p>
            <button
              type="button"
              onClick={() => startCamera(facingMode)}
              className="mt-4 flex min-h-[44px] items-center justify-center rounded-xl bg-red-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-red-500"
            >
              Retry Camera
            </button>
          </div>
        ) : (
          <div className="relative flex aspect-3/4 max-h-[66vh] sm:max-h-[72vh] w-full max-w-[370px] sm:max-w-md items-center justify-center overflow-hidden rounded-3xl border-2 border-slate-800 bg-slate-900 shadow-2xl">
            {/* Live Video Feed */}
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`h-full w-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
            />

            {/* Oval Alignment Frame */}
            <div className="pointer-events-none absolute h-60 sm:h-68 w-46 sm:w-52 rounded-[50%] border-2 border-dashed border-emerald-400/60 shadow-[0_0_25px_rgba(16,185,129,0.15)]" />

            {/* Switch Camera Button */}
            <button
              type="button"
              onClick={toggleCamera}
              title="Flip Camera"
              className="absolute top-3 right-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-900/70 text-white backdrop-blur-md hover:bg-slate-900"
            >
              🔄
            </button>

            {/* Enrolled profiles counter badge */}
            <div className="absolute top-4 left-4 rounded-lg bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-300 backdrop-blur-md">
              {loadingWorkers ? 'Loading faces...' : `${enrolledWorkers.length} Enrolled`}
            </div>

            {/* Status notification pill */}
            {!activeResult && (
              <div className="absolute bottom-4 inset-x-4 rounded-xl bg-slate-900/85 px-3 py-2 text-center text-xs font-semibold text-emerald-300 backdrop-blur-md shadow-lg border border-slate-700/50">
                {statusPill}
              </div>
            )}

            {/* Instant Confirmation Card Overlay */}
            {activeResult && activeResult.type === 'SUCCESS' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/85 p-6 text-center backdrop-blur-sm animate-fade-in">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/20 text-3xl text-emerald-400 shadow-[0_0_30px_rgba(52,211,153,0.4)]">
                  ✓
                </div>
                <h2 className="mt-3 text-xl font-bold text-white">
                  {activeResult.event?.workerNameSnapshot}
                </h2>
                <p className="text-xs font-mono text-emerald-400">
                  {activeResult.event?.workerCodeSnapshot}
                </p>
                <div className="mt-1 flex items-center justify-center gap-2 text-[11px] font-medium text-emerald-300">
                  <span>📅 Date: {activeResult.event?.attendanceDate || attendanceDate}</span>
                </div>

                <div className="mt-3 rounded-xl bg-slate-800/80 px-4 py-2 text-xs text-slate-300 border border-slate-700">
                  <p className="font-semibold text-white">
                    {activeResult.event?.workLocationNameSnapshot}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    {activeResult.event?.designationNameSnapshot}
                  </p>
                </div>

                <div
                  className={`mt-4 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold text-white shadow-lg ${
                    activeResult.event?.eventType === 'LUNCH_OUT'
                      ? 'bg-amber-600'
                      : activeResult.event?.eventType === 'LUNCH_IN'
                      ? 'bg-teal-600'
                      : activeResult.event?.eventType === 'DUTY_IN'
                      ? 'bg-emerald-600'
                      : 'bg-rose-600'
                  }`}
                >
                  <span>
                    {activeResult.event?.eventType === 'DUTY_IN'
                      ? '☀️ DUTY IN'
                      : activeResult.event?.eventType === 'LUNCH_OUT'
                      ? '🍱 LUNCH OUT (Break)'
                      : activeResult.event?.eventType === 'LUNCH_IN'
                      ? '🍱 LUNCH IN (Returned)'
                      : '🌙 DUTY OUT'}
                  </span>
                  <span className="text-white/80">
                    {activeResult.event?.timestamp ? new Intl.DateTimeFormat('en-IN', {
                      timeStyle: 'short',
                      timeZone: 'Asia/Kolkata',
                    }).format(new Date(activeResult.event.timestamp)) : ''}
                  </span>
                </div>

                {activeResult.workedDuration && (
                  <p className="mt-2 text-xs font-semibold text-emerald-300">
                    {activeResult.event?.eventType === 'LUNCH_IN'
                      ? `Lunch Break: ${activeResult.workedDuration}`
                      : `Worked: ${activeResult.workedDuration}`}
                  </p>
                )}

                {/* Controlled Next Worker Button */}
                <button
                  type="button"
                  onClick={handleNextWorker}
                  className="mt-4 w-full max-w-xs inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] py-2.5 sm:py-3 px-5 text-xs sm:text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/30 transition cursor-pointer"
                >
                  <span>➡️</span>
                  <span>Next Person / Scan Next</span>
                </button>
              </div>
            )}

            {/* UNKNOWN Face Warning Card Overlay */}
            {activeResult && activeResult.type === 'UNKNOWN' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/95 p-6 text-center backdrop-blur-md animate-fade-in">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500/20 text-3xl text-red-400 border-2 border-red-500/50 shadow-[0_0_30px_rgba(239,68,68,0.4)]">
                  ❓
                </div>
                <h2 className="mt-3 text-2xl font-black tracking-wider uppercase text-red-400">
                  UNKNOWN
                </h2>
                <p className="mt-1 text-xs font-bold text-slate-200 uppercase tracking-wide">
                  Face Not Registered
                </p>
                <div className="mt-3 rounded-xl bg-red-950/50 px-3.5 py-2 text-xs text-red-200 border border-red-500/30 max-w-xs">
                  {activeResult.message}
                </div>
                <button
                  type="button"
                  onClick={handleNextWorker}
                  className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-900/60 hover:bg-red-800 px-4 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
                >
                  <span>🔄</span>
                  <span>Try Again / Next Person</span>
                </button>
              </div>
            )}

            {/* Double Duty Confirmation Overlay */}
            {activeResult && activeResult.type === 'DOUBLE_DUTY_CONFIRM' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/95 p-6 text-center backdrop-blur-md animate-fade-in">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-indigo-500/20 text-3xl text-indigo-300 border-2 border-indigo-400/50 shadow-[0_0_30px_rgba(99,102,241,0.4)]">
                  🔁
                </div>
                <h2 className="mt-3 text-lg font-black uppercase tracking-wide text-indigo-300">
                  Start Double Duty (Session 2)?
                </h2>
                <p className="mt-1 text-base font-bold text-white">
                  {activeResult.workerName}
                </p>
                {activeResult.workerCode && (
                  <p className="text-xs font-mono text-indigo-300">{activeResult.workerCode}</p>
                )}
                <div className="mt-3 rounded-xl bg-indigo-950/60 px-3.5 py-2.5 text-xs text-indigo-100 border border-indigo-500/30 max-w-xs leading-relaxed font-medium">
                  {activeResult.message}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={confirmingDoubleDuty}
                    onClick={handleConfirmDoubleDuty}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 active:scale-95 px-4 py-2 text-xs font-bold text-white shadow transition cursor-pointer"
                  >
                    <span>✓</span>
                    <span>{confirmingDoubleDuty ? 'Starting…' : 'Confirm Session 2'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={confirmingDoubleDuty}
                    onClick={handleNextWorker}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 active:scale-95 px-4 py-2 text-xs font-bold text-slate-200 shadow transition cursor-pointer"
                  >
                    <span>✕</span>
                    <span>Cancel / Next</span>
                  </button>
                </div>
              </div>
            )}

            {/* Duplicate / 2 Times Not Allowed Overlay */}
            {activeResult && activeResult.type === 'DUPLICATE' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/95 p-6 text-center backdrop-blur-md animate-fade-in">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-500/20 text-3xl text-amber-400 border-2 border-amber-500/50 shadow-[0_0_30px_rgba(245,158,11,0.4)]">
                  ⚠️
                </div>
                <h2 className="mt-3 text-lg font-black uppercase tracking-wide text-amber-400">
                  2 Times Not Allowed
                </h2>
                <p className="mt-1 text-base font-bold text-white">
                  {activeResult.workerName}
                </p>
                {activeResult.workerCode && (
                  <p className="text-xs font-mono text-amber-300">{activeResult.workerCode}</p>
                )}
                <div className="mt-3 rounded-xl bg-amber-950/50 px-3.5 py-2.5 text-xs text-amber-200 border border-amber-500/30 max-w-xs leading-relaxed font-medium">
                  {activeResult.message}
                </div>
                <button
                  type="button"
                  onClick={handleNextWorker}
                  className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 px-4 py-2 text-xs font-bold text-slate-950 shadow transition cursor-pointer"
                >
                  <span>➡️</span>
                  <span>Continue / Next Person</span>
                </button>
              </div>
            )}

            {/* Geofence / Location Boundary Overlay */}
            {activeResult && activeResult.type === 'GEOFENCE' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/95 p-6 text-center backdrop-blur-md animate-fade-in">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-500/20 text-3xl text-rose-400 border-2 border-rose-500/50 shadow-[0_0_30px_rgba(244,63,94,0.4)]">
                  📍
                </div>
                <h2 className="mt-3 text-lg font-black uppercase tracking-wide text-rose-400">
                  Location Fencing Boundary
                </h2>
                <p className="mt-1 text-base font-bold text-white">
                  {activeResult.workerName}
                </p>
                {activeResult.workerCode && (
                  <p className="text-xs font-mono text-rose-300">{activeResult.workerCode}</p>
                )}
                <div className="mt-3 rounded-xl bg-rose-950/60 px-4 py-3 text-xs text-rose-200 border border-rose-500/30 max-w-sm leading-relaxed font-medium">
                  {activeResult.message}
                </div>
                <button
                  type="button"
                  onClick={handleNextWorker}
                  className="mt-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 active:scale-95 px-5 py-2.5 text-xs font-bold text-slate-950 shadow transition cursor-pointer"
                >
                  <span>🔄</span>
                  <span>Try Again / Next Person</span>
                </button>
              </div>
            )}

            {/* General Error Overlay */}
            {activeResult && activeResult.type === 'ERROR' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/90 p-6 text-center backdrop-blur-sm">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500/20 text-3xl text-red-400">
                  ✕
                </div>
                <h2 className="mt-3 text-base font-bold text-white">
                  {activeResult.workerName || 'Attention'}
                </h2>
                {activeResult.workerCode && (
                  <p className="text-xs font-mono text-slate-400">{activeResult.workerCode}</p>
                )}
                <p className="mt-3 text-xs text-red-300 max-w-xs">{activeResult.message}</p>
                <button
                  type="button"
                  onClick={handleNextWorker}
                  className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
                >
                  <span>🔄</span>
                  <span>Continue / Next</span>
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Worker Transfer Modal */}
      {showTransferModal && (
        <TransferModal
          firms={firms}
          firmId={selectedFirmId}
          defaultDate={attendanceDate}
          fallbackWorkers={enrolledWorkers}
          worker={
            activeResult?.workerId || activeResult?.event?.workerId
              ? {
                  _id: activeResult.workerId || activeResult.event?.workerId,
                  fullName: activeResult.workerName || activeResult.event?.workerNameSnapshot,
                  workerCode: activeResult.workerCode || activeResult.event?.workerCodeSnapshot,
                  firm: selectedFirmId,
                }
              : null
          }
          currentDeployment={
            activeResult?.workLocationId || activeResult?.event?.workLocationIdSnapshot
              ? {
                  workLocation: activeResult.workLocationId || activeResult.event?.workLocationIdSnapshot,
                  workLocationNameSnapshot: activeResult.workLocationName || activeResult.event?.workLocationNameSnapshot,
                  firmNameSnapshot: firms.find((f) => String(f._id || f) === String(selectedFirmId))?.name || '',
                }
              : null
          }
          onClose={() => setShowTransferModal(false)}
          onSuccess={(msg) => {
            setShowTransferModal(false);
            setStatusPill(`✓ ${msg}`);
            if (selectedFirmId) {
              fetchFirmFaceDescriptors(selectedFirmId)
                .then((res) => {
                  setEnrolledWorkers(res.descriptors || []);
                })
                .catch(() => {});
            }
          }}
        />
      )}

      {/* Bottom Footer Info */}
      <footer className="border-t border-slate-900 bg-slate-950 px-4 py-2 text-center text-[11px] text-slate-500">
        Hands-free continuous recognition · Raghav Farms Poultry Attendance Module
      </footer>
    </div>
  );
}
