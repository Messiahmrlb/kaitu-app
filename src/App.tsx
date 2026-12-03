import { useState, useEffect, useRef } from 'react';
import {
  AppBar,
  Toolbar,
  Typography,
  Container,
  Box,
  Button,
  Card,
  Stack,
  IconButton,
  Fab,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Snackbar,
  FormControlLabel,
  Alert,
  Chip,
  Divider,
  Menu,
  MenuItem,
  ListItemIcon,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { SxProps, Theme } from '@mui/material/styles';

/** 编辑页土样卡片内「信息格」统一样式：divider 边框 + 浅底 + 圆角 8（替代原写死 #f5f5f5 灰底） */
const infoTileSx: SxProps<Theme> = {
  flex: 1,
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: RADIUS.tile,
  p: 1,
  textAlign: 'center',
  cursor: 'pointer',
  bgcolor: 'background.default',
  transition: 'background .15s',
  '&:hover': { bgcolor: (t) => alpha(t.palette.primary.main, 0.06) },
};

/** 土样卡片上的「试验项目冲突」提示条统一样式：整条可点，点击进入录入修改 */
const sampleConflictAlertSx: SxProps<Theme> = {
  mt: 1,
  cursor: 'pointer',
  py: 0.5,
  '& .MuiAlert-icon': { py: 0.5 },
  '& .MuiAlert-message': { py: 0.25, width: '100%' },
};
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import TableChartIcon from '@mui/icons-material/TableChart';
import PictureAsPdfIcon from '@mui/icons-material/PictureAsPdf';
import DescriptionIcon from '@mui/icons-material/Description';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import InboxIcon from '@mui/icons-material/Inbox';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import SettingsIcon from '@mui/icons-material/Settings';
import CloseIcon from '@mui/icons-material/Close';
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary';
import Checkbox from '@mui/material/Checkbox';
import { SoilRecord, SoilSample, RecordMode, EngineeringInfo } from './types';
import { MODE_LABELS, siltySandSymbol, recordTestColumns } from './constants';
import { loadRecords, saveRecords } from './storage';
import { CMA_DEFAULT, CmaHeaderSettings } from './cmaHeader';
import { loadCmaHeader, saveCmaHeader } from './cmaStorage';
import { App as CapacitorApp } from '@capacitor/app';
import {
  newRecord,
  newSample,
  newSamplesBatch,
  buildRecordSamples,
  sortRecordsByHole,
  renumberSamplesByHole,
  nextSeq,
  insertSampleAt,
  renumberDigitsOnly,
  disturbedTestConflicts,
  isPermQuickConflict,
  isQuickShearBothConflict,
  recordConflictCount,
  upsertRecord,
  isRecordDirty,
  todayStr,
  recordTitle,
} from './utils';
import { exportRecordsXlsx } from './xlsxExport';
import { exportRecordsDocx } from './docxExport';
import { exportSamplePhotos } from './photoExport';
import { RADIUS } from './theme';
import { exportRecordsPdf } from './pdfExport';
import {
  deleteSamplePhoto,
  deleteSamplePhotos,
  getSamplePhoto,
  listSamplePhotoIds,
} from './photoStore';
import EngineeringInfoForm from './components/EngineeringInfoForm';
import SampleDialog from './components/SampleDialog';
import type { SampleFocusField } from './components/SampleDialog';
import SamplePhotoButton from './components/SamplePhotoButton';
import ModeSelectDialog from './components/ModeSelectDialog';
import BatchCheckDialog from './components/BatchCheckDialog';
import ImportDeliveryDialog from './components/ImportDeliveryDialog';
import ExportSelectDialog from './components/ExportSelectDialog';
import NewRecordSetupDialog from './components/NewRecordSetupDialog';
import CmaSettingsDialog from './components/CmaSettingsDialog';

type View = 'list' | 'editor';

export default function App() {
  const [records, setRecords] = useState<SoilRecord[]>([]);
  const [view, setView] = useState<View>('list');
  const [editing, setEditing] = useState<SoilRecord | null>(null);

  /**
   * 试验项目「存储值 → 显示名」映射：记录可自定义固结/剪切列的名称，
   * 卡片等处展示时用显示名，避免与勾选界面里的列名对不上。
   */
  const testLabelMap = new Map(recordTestColumns(editing).map((c) => [c.key, c.label]));

  // 新建记录时的格式选择对话框
  const [modeDialogOpen, setModeDialogOpen] = useState(false);
  // 新建记录：选完格式后，再弹「孔号 + 数量」设置框
  const [setupOpen, setSetupOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<RecordMode | null>(null);

  // 导入送样单对话框
  const [importOpen, setImportOpen] = useState(false);

  // 导入 / 导出下拉菜单（锚点即顶部按钮）
  const [exportMenuAnchor, setExportMenuAnchor] = useState<HTMLElement | null>(null);
  // 勾选式导出对话框（pdf/docx = 多孔合并一个文件；xlsx = 按孔号前缀分组多个文件；
  // photos = 所选孔的留档照片打包 zip 下载/分享）
  const [exportOpen, setExportOpen] = useState(false);
  const [exportMode, setExportMode] = useState<'pdf' | 'xlsx' | 'docx' | 'photos'>('pdf');

  // CMA 页眉设置（PDF 版本行 / 文件编号）：全局持久化，不跟随单条记录
  const [cmaHeader, setCmaHeader] = useState<CmaHeaderSettings>(CMA_DEFAULT);
  const [cmaOpen, setCmaOpen] = useState(false);

  // 土样编辑对话框
  const [sampleDialogOpen, setSampleDialogOpen] = useState(false);
  const [editingSample, setEditingSample] = useState<SoilSample | null>(null);
  /** 本次打开录入框的是新建/插入土样吗（取消时需在 SampleDialog 里回滚本次照片） */
  const [editingSampleIsNew, setEditingSampleIsNew] = useState(false);
  const [sampleIndex, setSampleIndex] = useState<number>(-1); // -1 表示新增
  const [sampleFocusField, setSampleFocusField] = useState<SampleFocusField | undefined>(undefined);
  // 插入土样的位置（null=非插入；>=0=在该索引前插入，保存时按孔号重排编号）
  const [insertIndex, setInsertIndex] = useState<number | null>(null);

  // 批量勾选对话框（试验项目 / 扰动土）
  const [batchCheckOpen, setBatchCheckOpen] = useState(false);

  // 提示与删除确认
  const [snack, setSnack] = useState<{
    msg: string;
    sev: 'success' | 'error' | 'info' | 'warning';
  }>({
    msg: '',
    sev: 'info',
  });
  const [deleteRecord, setDeleteRecord] = useState<SoilRecord | null>(null);
  // 土样卡片红删除的二次确认：锁住当时的 idx/土样，避免确认时列表已变化
  const [deleteSampleTarget, setDeleteSampleTarget] = useState<{ idx: number; sample: SoilSample } | null>(
    null,
  );
  const [deleteSamplePhotoCount, setDeleteSamplePhotoCount] = useState(0);
  const [deleteSampleWithPhotos, setDeleteSampleWithPhotos] = useState(true);
  // 删除确认框里的「同步删除留档照片」统计与勾选状态
  const [deletePhotoCount, setDeletePhotoCount] = useState(0);
  const [deleteWithPhotos, setDeleteWithPhotos] = useState(true);
  const [batchPhotoCount, setBatchPhotoCount] = useState(0);
  const [batchWithPhotos, setBatchWithPhotos] = useState(true);
  const [batchPhotoIds, setBatchPhotoIds] = useState<string[]>([]);

  // 批量添加土样：数量输入与处理（允许留空，点击添加时再兜底为 1）
  const [batchCount, setBatchCount] = useState<string>('8');

  // 记录级排序方向（首页列表视图）
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  // 批量选择 / 删除 / 改日期模式
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // 批量删除确认：'selected'=删除选中，'all'=清空全部
  const [batchConfirm, setBatchConfirm] = useState<'selected' | 'all' | null>(null);
  // 批量修改开土日期（选择模式内）
  const [batchDateOpen, setBatchDateOpen] = useState(false);
  const [batchDate, setBatchDate] = useState('');
  // 批量填写工程编号（选择模式内）
  const [batchCodeOpen, setBatchCodeOpen] = useState(false);
  const [batchCode, setBatchCode] = useState('');

  /** 持久化记录列表 */
  const persist = async (next: SoilRecord[]) => {
    setRecords(next);
    await saveRecords(next);
  };

  // 启动时从本地存储恢复全部记录（Web=localStorage，安卓原生=SharedPreferences），
  // 避免「保存后刷新网页记录又消失」。仅挂载时执行一次。
  useEffect(() => {
    loadRecords().then(setRecords).catch(() => {});
  }, []);

  // 启动时恢复 CMA 页眉设置（版本行 / 文件编号）。全局设置，改一次长期生效。
  useEffect(() => {
    loadCmaHeader().then(setCmaHeader).catch(() => {});
  }, []);

  // 保持最新编辑态/记录列表引用，供「页面隐藏或关闭」时的兜底自动保存使用
  const editingRef = useRef<SoilRecord | null>(null);
  const recordsRef = useRef<SoilRecord[]>([]);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  /**
   * 页面隐藏 / 关闭（切后台、关标签页、退出应用）时兜底保存当前编辑记录，
   * 防止未点「保存」即关闭导致数据丢失。有改动才写，避免无谓写入。
   */
  useEffect(() => {
    const flush = () => {
      const rec = editingRef.current;
      if (!rec) return;
      const list = recordsRef.current;
      // 无改动则跳过（新记录列表中没有，视为有改动）
      if (!isRecordDirty(list, rec)) return;
      const next = upsertRecord(list, rec);
      recordsRef.current = next;
      setRecords(next);
      // Web 端底层为 localStorage（同步写入）；原生端异步写入尽力而为
      void saveRecords(next);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  // ---------- 新建 / 打开 ----------
  const handleModeSelect = (mode: RecordMode) => {
    setModeDialogOpen(false);
    setPendingMode(mode);
    setSetupOpen(true);
  };

  /** 新建记录第二步确认：用孔号 + 数量直接生成一份已编好号的记录 */
  const handleSetupConfirm = (holeCode: string, count: number, rCount: number) => {
    const mode = pendingMode ?? 'A';
    const rec = newRecord(mode);
    const hole = holeCode.trim();
    rec.engineering.holeCode = hole;
    // 名称直接用孔号：列表里每条都是开土记录，「开土记录 ZK5」这种前缀纯属重复，
    // 手机上还会把标题行挤到换行。旧记录由 recordTitle() 在显示时统一剥离。
    if (hole) rec.name = hole;
    rec.samples = buildRecordSamples(hole, count, rCount);
    setSetupOpen(false);
    setPendingMode(null);
    setEditing(rec);
    setView('editor');
  };

  const openExisting = (rec: SoilRecord) => {
    setEditing({ ...rec });
    setView('editor');
  };

  const updateEditing = (patch: Partial<SoilRecord>) =>
    setEditing((prev) => (prev ? { ...prev, ...patch, updatedAt: Date.now() } : prev));

  /**
   * 工程信息变更：孔号（holeCode）变化时，实时把现有土样的土号前缀同步为新孔号。
   * 其余字段照常更新；若尚未录入任何土样则不触发重编号。
   */
  const handleEngineeringChange = (v: EngineeringInfo) => {
    const oldHole = editing?.engineering.holeCode ?? '';
    const newHole = (v.holeCode ?? '').trim();
    const patch: Partial<SoilRecord> = { engineering: v };
    if (newHole !== oldHole && (editing?.samples?.length ?? 0) > 0) {
      patch.samples = renumberSamplesByHole(editing!.samples, oldHole, newHole);
    }
    updateEditing(patch);
  };

  /** 把当前编辑记录写回记录列表并落盘（不改变视图） */
  const commitEditing = async (rec: SoilRecord): Promise<SoilRecord[]> => {
    const next = upsertRecord(records, rec);
    await persist(next);
    return next;
  };

  const saveEditing = async () => {
    if (!editing) return;
    await commitEditing(editing);
    setSnack({ msg: '记录已保存', sev: 'success' });
    setView('list');
    setEditing(null);
  };

  /**
   * 返回列表：先自动保存再离开，避免误触返回丢失数据。
   * 全新的空记录（无孔号、无土样）不落盘，避免产生无用空记录。
   */
  const autoSaveAndBack = async () => {
    if (editing) {
      const stored = records.find((r) => r.id === editing.id);
      const pristineNew =
        !stored &&
        (editing.samples?.length ?? 0) === 0 &&
        !(editing.engineering?.holeCode ?? '').trim();
      if (!pristineNew && isRecordDirty(records, editing)) {
        await commitEditing(editing);
        setSnack({ msg: '已自动保存', sev: 'success' });
      }
    }
    setView('list');
    setEditing(null);
  };

  // 安卓硬件返回键：优先关闭已打开的对话框；编辑页先自动保存再返回；列表页退出应用。
  // 用 ref 保存「最新一版」处理器，避免监听器闭包拿到过期的 editing/records。
  const hardwareBackRef = useRef<() => void>(() => {});
  useEffect(() => {
    hardwareBackRef.current = () => {
      if (deleteSampleTarget) {
        setDeleteSampleTarget(null);
        return;
      }
      if (deleteRecord) {
        setDeleteRecord(null);
        return;
      }
      if (batchConfirm) {
        setBatchConfirm(null);
        return;
      }
      if (sampleDialogOpen) {
        setSampleDialogOpen(false);
        setInsertIndex(null);
        setEditingSampleIsNew(false);
        return;
      }
      if (batchCheckOpen) {
        setBatchCheckOpen(false);
        return;
      }
      if (importOpen) {
        setImportOpen(false);
        return;
      }
      if (setupOpen) {
        setSetupOpen(false);
        setPendingMode(null);
        return;
      }
      if (modeDialogOpen) {
        setModeDialogOpen(false);
        return;
      }
      if (view === 'editor') {
        void autoSaveAndBack();
        return;
      }
      void CapacitorApp.exitApp();
    };
  });

  useEffect(() => {
    let disposed = false;
    let remove: (() => Promise<void>) | undefined;
    void CapacitorApp.addListener('backButton', () => hardwareBackRef.current()).then((h) => {
      remove = () => h.remove();
      // 组件已卸载才拿到句柄时立即移除，避免监听器泄漏
      if (disposed) void remove();
    });
    return () => {
      disposed = true;
      if (remove) void remove();
    };
  }, []);

  // ---------- 土样增删改 ----------
  const openNewSample = () => {
    if (!editing) return;
    // 默认编号取「当前最大数字编号 +1」（忽略 ZK1-R1 这类字母号），并带上孔号前缀，
    // 避免插入 R 号后追加时按样本总数+1 跳号（如 5 个数字+1 个 R 后误给 -7）。
    const hole = (editing.engineering.holeCode ?? '').trim();
    const seq = nextSeq(editing.samples);
    const defNumber = hole ? `${hole}-${seq}` : `-${seq}`;
    setEditingSample(newSample(seq, defNumber));
    setEditingSampleIsNew(true);
    setSampleIndex(-1);
    setInsertIndex(null);
    setSampleFocusField(undefined);
    setSampleDialogOpen(true);
  };

  const openEditSample = (idx: number, focus?: SampleFocusField) => {
    if (!editing) return;
    setEditingSample({ ...editing.samples[idx] });
    setEditingSampleIsNew(false);
    setSampleIndex(idx);
    setInsertIndex(null);
    setSampleFocusField(focus);
    setSampleDialogOpen(true);
  };

  /** 在 idx 之前插入一条新土样：打开空白录入框，保存时仅插入、不重排（保留 ZK1-R1 等手工编号） */
  const openInsertSample = (idx: number) => {
    if (!editing) return;
    const hole = (editing.engineering.holeCode ?? '').trim();
    const defNumber = hole ? `${hole}-${idx + 1}` : `-${idx + 1}`;
    setEditingSample(newSample(idx + 1, defNumber));
    setEditingSampleIsNew(true);
    setSampleIndex(-1);
    setInsertIndex(idx);
    setSampleFocusField(undefined);
    setSampleDialogOpen(true);
  };

  const saveSample = (s: SoilSample) => {
    if (!editing) return;
    if (insertIndex !== null) {
      // 插入模式：在 insertIndex 处插入，然后仅重排纯数字编号（1,2,3…），
      // 保留 ZK1-R1 这类含 R 的手工编号不动。
      const hole = (editing.engineering.holeCode ?? '').trim();
      const inserted = insertSampleAt(editing.samples, insertIndex, s);
      updateEditing({ samples: renumberDigitsOnly(inserted, hole) });
      setInsertIndex(null);
    } else if (sampleIndex < 0) {
      updateEditing({ samples: [...editing.samples, s] });
    } else {
      const samples = [...editing.samples];
      samples[sampleIndex] = s;
      updateEditing({ samples });
    }
    setSampleDialogOpen(false);
    setEditingSampleIsNew(false);
  };

  /** 点红删除只打开确认框，不再一点就删；异步读取该土样是否有留档照片 */
  const openDeleteSampleConfirm = (idx: number) => {
    if (!editing) return;
    const sample = editing.samples[idx];
    if (!sample) return;
    setDeleteSampleTarget({ idx, sample });
    setDeleteSampleWithPhotos(true);
    setDeleteSamplePhotoCount(0);
    void getSamplePhoto(sample.id)
      .then((entry) => setDeleteSamplePhotoCount(entry ? 1 : 0))
      .catch(() => setDeleteSamplePhotoCount(0));
  };

  /** 确认删除土样：移除该条（不重排土号）；勾选时同步删照片，失败只提示不阻断 */
  const handleDeleteSample = async () => {
    if (!editing || !deleteSampleTarget) return;
    const { idx, sample } = deleteSampleTarget;
    const syncPhotos = deleteSampleWithPhotos && deleteSamplePhotoCount > 0;
    updateEditing({ samples: editing.samples.filter((_, i) => i !== idx) });
    setDeleteSampleTarget(null);
    setDeleteSamplePhotoCount(0);
    if (syncPhotos) {
      try {
        await deleteSamplePhoto(sample.id);
        setSnack({ msg: `土样已删除，已同步删除 ${deleteSamplePhotoCount} 张照片`, sev: 'success' });
      } catch {
        setSnack({ msg: '土样已删除，但照片清理失败', sev: 'warning' });
      }
    } else {
      setSnack({ msg: '土样已删除', sev: 'success' });
    }
  };

  /** 批量添加 N 条土样，土号按孔号前缀自动编号（见 utils.newSamplesBatch） */
  const addBatchSamples = () => {
    if (!editing) return;
    const count = Math.max(1, Math.floor(Number(batchCount)) || 1);
    const added = newSamplesBatch(count, editing.engineering.holeCode, editing.samples);
    updateEditing({ samples: [...editing.samples, ...added] });
    setSnack({ msg: `已批量添加 ${added.length} 条土样`, sev: 'success' });
  };

  // ---------- 删除记录（含留档照片） ----------
  /** 统计这些土样 id 中已留档照片的张数；IndexedDB 不可用时按 0 处理，不阻断删除 */
  const countPhotosForSampleIds = async (sampleIds: string[]): Promise<number> => {
    if (sampleIds.length === 0) return 0;
    try {
      const stored = await listSamplePhotoIds();
      const wanted = new Set(sampleIds);
      return stored.filter((id) => wanted.has(id)).length;
    } catch {
      return 0;
    }
  };

  /** 按样本 id 清理照片；失败只返回状态，绝不阻断记录删除 */
  const removePhotos = async (sampleIds: string[]): Promise<boolean> => {
    if (sampleIds.length === 0) return true;
    try {
      await deleteSamplePhotos(sampleIds);
      return true;
    } catch {
      return false;
    }
  };

  /** 打开单孔删除确认框时异步算照片数 */
  const openDeleteConfirm = (rec: SoilRecord) => {
    const ids = (rec.samples ?? []).map((s) => s.id);
    setDeleteRecord(rec);
    setDeleteWithPhotos(true);
    setDeletePhotoCount(0);
    void countPhotosForSampleIds(ids).then(setDeletePhotoCount);
  };

  /** 打开批量删除确认框（selected=选中，all=全部）时异步算照片数 */
  const openBatchDeleteConfirm = (kind: 'selected' | 'all') => {
    const targets = kind === 'all' ? records : records.filter((r) => selected.includes(r.id));
    const ids = targets.flatMap((r) => (r.samples ?? []).map((s) => s.id));
    setBatchPhotoIds(ids);
    setBatchWithPhotos(true);
    setBatchPhotoCount(0);
    setBatchConfirm(kind);
    void countPhotosForSampleIds(ids).then(setBatchPhotoCount);
  };

  const handleDeleteRecord = async () => {
    if (!deleteRecord) return;
    const sampleIds = (deleteRecord.samples ?? []).map((s) => s.id);
    const withPhotos = deleteWithPhotos && deletePhotoCount > 0;
    await persist(records.filter((r) => r.id !== deleteRecord.id));
    setDeleteRecord(null);
    const ok = withPhotos ? await removePhotos(sampleIds) : true;
    if (!ok) {
      setSnack({ msg: '记录已删除，但照片清理失败', sev: 'warning' });
      return;
    }
    setSnack({
      msg: withPhotos ? `记录已删除，已同步删除 ${deletePhotoCount} 张照片` : '记录已删除',
      sev: 'info',
    });
  };

  // ---------- 导出（勾选式） ----------
  /**
   * 导出勾选的记录：
   * - pdf    → 多孔合并为一个 PDF（≥2 孔自动启用「多孔合并同页」，单孔保持旧格式）；
   * - docx   → 多孔合并为一个 Word（模板手术，可在 Word/WPS 编辑）；
   * - xlsx   → 按字母孔号前缀分组，每组一个文件（连续下载）；
   * - photos → 所选孔的全部留档照片打包 zip（文件名保留工程号_土号，微信可
   *            以文件形式转发）；原生端写入文档目录后系统分享该 zip。
   * 导出结束后由对话框关闭自身，结果统一用 Snackbar 提示。
   */
  const handleExportSelected = async (
    selected: SoilRecord[],
    openDateOverride = '',
  ): Promise<void> => {
    try {
      const res =
        exportMode === 'photos'
          ? await exportSamplePhotos(selected)
          : exportMode === 'pdf'
            ? await exportRecordsPdf(selected, cmaHeader, openDateOverride)
            : exportMode === 'docx'
              ? await exportRecordsDocx(selected, openDateOverride, cmaHeader)
              : await exportRecordsXlsx(selected);
      // photos 模式与日期无关，不传日期覆盖；导出结束统一 snack 提示
      if (res.message) {
        setSnack({ msg: res.message, sev: res.success ? 'success' : 'error' });
      }
    } catch (e: any) {
      setSnack({ msg: '导出失败：' + (e?.message ?? String(e)), sev: 'error' });
    } finally {
      setExportOpen(false);
    }
  };

  // ---------- 批量选择 / 删除 ----------
  const toggleSelect = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const deleteSelected = async () => {
    const sampleIds = records
      .filter((r) => selected.includes(r.id))
      .flatMap((r) => (r.samples ?? []).map((s) => s.id));
    const withPhotos = batchWithPhotos && batchPhotoCount > 0;
    const count = selected.length;
    await persist(records.filter((r) => !selected.includes(r.id)));
    setSnack({ msg: `已删除选中的 ${count} 份记录`, sev: 'info' });
    const ok = withPhotos ? await removePhotos(sampleIds.length ? sampleIds : batchPhotoIds) : true;
    if (!ok) {
      setSnack({ msg: `已删除选中的 ${count} 份记录，但照片清理失败`, sev: 'warning' });
    } else if (withPhotos) {
      setSnack({
        msg: `已删除选中的 ${count} 份记录，已同步删除 ${batchPhotoCount} 张照片`,
        sev: 'info',
      });
    }
    setSelected([]);
    setSelectMode(false);
  };

  /** 批量把选中记录的开土日期统一改为 batchDate（写入存储，后续导出均生效）。
   *  允许留空：清空日期（适应现场手写日期、后补的场景），导出按未填日期兜底。 */
  const applyBatchDate = async () => {
    const d = batchDate.trim();
    if (selected.length === 0) return;
    await persist(
      records.map((r) =>
        selected.includes(r.id)
          ? { ...r, engineering: { ...r.engineering, openDate: d } }
          : r,
      ),
    );
    setSnack({
      msg: d ? `已把 ${selected.length} 份记录的开土日期改为 ${d}` : `已清空 ${selected.length} 份记录的开土日期`,
      sev: 'success',
    });
    setBatchDateOpen(false);
    setSelected([]);
    setSelectMode(false);
  };

  /** 批量把选中记录的工程编号统一改为 batchCode（写入存储，后续导出均生效） */
  const applyBatchCode = async () => {
    const code = batchCode.trim();
    if (!code || selected.length === 0) return;
    await persist(
      records.map((r) =>
        selected.includes(r.id)
          ? { ...r, engineering: { ...r.engineering, projectCode: code } }
          : r,
      ),
    );
    setSnack({ msg: `已把 ${selected.length} 份记录的工程编号改为 ${code}`, sev: 'success' });
    setBatchCodeOpen(false);
    setSelected([]);
    setSelectMode(false);
  };

  const clearAll = async () => {
    const sampleIds = records.flatMap((r) => (r.samples ?? []).map((s) => s.id));
    const withPhotos = batchWithPhotos && batchPhotoCount > 0;
    await persist([]);
    setSnack({ msg: '已清空全部记录', sev: 'info' });
    const ok = withPhotos ? await removePhotos(sampleIds.length ? sampleIds : batchPhotoIds) : true;
    if (!ok) {
      setSnack({ msg: '已清空全部记录，但照片清理失败', sev: 'warning' });
    } else if (withPhotos) {
      setSnack({
        msg: `已清空全部记录，已同步删除 ${batchPhotoCount} 张照片`,
        sev: 'info',
      });
    }
    setSelected([]);
    setSelectMode(false);
  };

  /** 手动上下挪动记录顺序（idx 为当前位置，delta 为 -1/1） */
  const moveRecord = (idx: number, delta: number) => {
    const j = idx + delta;
    if (j < 0 || j >= records.length) return;
    const next = [...records];
    const [it] = next.splice(idx, 1);
    next.splice(j, 0, it);
    persist(next);
  };

  // ---------- 列表视图 ----------
  const renderList = () => {
    const selectedSet = new Set(selected);
    const disturbCount = (rec: SoilRecord) =>
      rec.samples.filter((s) => s.disturbance === '扰动').length;
    return (
      <Box>
        <AppBar position="sticky" color="primary">
          <Toolbar sx={{ px: { xs: 1, sm: 2 }, gap: { xs: 0.5, sm: 1 } }}>
            <Typography variant="h6" noWrap sx={{ flexGrow: 1, minWidth: 0 }}>
              开土记录录入
            </Typography>
            {!selectMode && (
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  setSelectMode(true);
                  setSelected([]);
                }}
                sx={{
                  minWidth: 0,
                  px: { xs: 0.75, sm: 1.5 },
                  whiteSpace: 'nowrap',
                  fontSize: { xs: 12, sm: 14 },
                }}
              >
                批量操作
              </Button>
            )}
            <Button
              color="inherit"
              size="small"
              endIcon={<ArrowDropDownIcon />}
              aria-haspopup="menu"
              aria-label="导入或导出"
              aria-controls={exportMenuAnchor ? 'import-export-menu' : undefined}
              aria-expanded={exportMenuAnchor ? 'true' : undefined}
              onClick={(e) => setExportMenuAnchor(e.currentTarget)}
              sx={{
                minWidth: 0,
                px: { xs: 0.5, sm: 1.5 },
                whiteSpace: 'nowrap',
                flexShrink: 0,
                fontSize: { xs: 12, sm: 14 },
                '& .MuiButton-endIcon': { mr: 0, ml: { xs: 0.25, sm: 1 } },
              }}
            >
              导入 / 导出
            </Button>
            <Menu
              id="import-export-menu"
              anchorEl={exportMenuAnchor}
              open={!!exportMenuAnchor}
              onClose={() => setExportMenuAnchor(null)}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              transformOrigin={{ vertical: 'top', horizontal: 'right' }}
              MenuListProps={{ dense: true }}
              // 手机触控：菜单项实际命中高度提到 44px（视觉仍保持 dense 紧凑）
              sx={{ '& .MuiMenuItem-root': { minHeight: 44 } }}
            >
              <MenuItem
                onClick={() => {
                  setExportMenuAnchor(null);
                  setImportOpen(true);
                }}
              >
                <ListItemIcon>
                  <UploadFileIcon fontSize="small" />
                </ListItemIcon>
                导入送样单
              </MenuItem>
              {/* 导入与三个导出项方向相反，加一条分隔线避免误点 */}
              <Divider sx={{ my: 0.5 }} />
              <MenuItem
                onClick={() => {
                  setExportMenuAnchor(null);
                  setExportMode('pdf');
                  setExportOpen(true);
                }}
              >
                <ListItemIcon>
                  <PictureAsPdfIcon fontSize="small" />
                </ListItemIcon>
                导出 PDF…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setExportMenuAnchor(null);
                  setExportMode('docx');
                  setExportOpen(true);
                }}
              >
                <ListItemIcon>
                  <DescriptionIcon fontSize="small" />
                </ListItemIcon>
                导出 Word…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setExportMenuAnchor(null);
                  setExportMode('xlsx');
                  setExportOpen(true);
                }}
              >
                <ListItemIcon>
                  <TableChartIcon fontSize="small" />
                </ListItemIcon>
                导出电子表格…
              </MenuItem>
              {/* 照片导出：勾选孔后打包 zip 下载（文件名保留工程号_土号，微信可转发），与日期无关 */}
              <MenuItem
                onClick={() => {
                  setExportMenuAnchor(null);
                  setExportMode('photos');
                  setExportOpen(true);
                }}
              >
                <ListItemIcon>
                  <PhotoLibraryIcon fontSize="small" />
                </ListItemIcon>
                导出土样照片…
              </MenuItem>
            </Menu>
            <IconButton
              color="inherit"
              size="small"
              aria-label="CMA 设置"
              title="CMA 设置（PDF 页眉版本行与文件编号）"
              onClick={() => setCmaOpen(true)}
              sx={{ flexShrink: 0 }}
            >
              <SettingsIcon fontSize="small" />
            </IconButton>
          </Toolbar>
        </AppBar>

        {/* 选择模式工具条 */}
        {selectMode && (
          <Box
            sx={{
              position: 'sticky',
              top: 56,
              zIndex: 2,
              bgcolor: (t) => alpha(t.palette.primary.main, 0.08),
              borderBottom: (t) => `1px solid ${alpha(t.palette.primary.main, 0.22)}`,
              px: 2,
              py: 0.75,
            }}
          >
            {/* 第一行：选中状态 + 全选 + 退出。手机窄屏下固定单行，不参与换行 */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Typography
                variant="body2"
                sx={{ flexGrow: 1, minWidth: 0, fontWeight: 600, color: 'primary.dark' }}
              >
                已选 {selected.length} 项
              </Typography>
              <Button
                size="small"
                onClick={() => setSelected(records.map((r) => r.id))}
                sx={{ minWidth: 0, px: 1 }}
              >
                全选
              </Button>
              <IconButton
                size="small"
                aria-label="退出批量操作"
                onClick={() => {
                  setSelectMode(false);
                  setSelected([]);
                }}
                sx={{ color: 'text.secondary' }}
              >
                <CloseIcon fontSize="small" />
              </IconButton>
            </Box>
            {/* 第二行：批量操作。四个按钮窄屏单行容纳（文案压缩+去间距）；清空靠右隔离 */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.25 }}>
              <Button
                size="small"
                variant="outlined"
                disabled={selected.length === 0}
                onClick={() => {
                  setBatchDate(todayStr());
                  setBatchDateOpen(true);
                }}
                sx={{ flexShrink: 0, minWidth: 0, px: 1 }}
              >
                改日期
              </Button>
              <Button
                size="small"
                variant="outlined"
                disabled={selected.length === 0}
                onClick={() => {
                  setBatchCode('');
                  setBatchCodeOpen(true);
                }}
                sx={{ flexShrink: 0, minWidth: 0, px: 1 }}
              >
                填编号
              </Button>
              <Button
                size="small"
                color="error"
                variant="contained"
                disabled={selected.length === 0}
                onClick={() => openBatchDeleteConfirm('selected')}
                sx={{ flexShrink: 0, minWidth: 0, px: 1 }}
              >
                删除
              </Button>
              <Button
                size="small"
                onClick={() => openBatchDeleteConfirm('all')}
                sx={{ flexShrink: 0, minWidth: 0, px: 1, color: 'text.secondary', ml: 'auto' }}
              >
                清空全部
              </Button>
            </Box>
          </Box>
        )}

        <Container maxWidth="sm" sx={{ py: 2 }}>
          {records.length === 0 ? (
            <Box
              sx={{
                textAlign: 'center',
                color: 'text.secondary',
                mt: 8,
                px: 3,
              }}
            >
              <InboxIcon sx={{ fontSize: 64, color: 'action.disabled', mb: 1 }} />
              <Typography variant="subtitle1" color="text.secondary">
                还没有开土记录
              </Typography>
              <Typography variant="body2" sx={{ mt: 0.5 }}>
                点击右下角的“+”按钮，新建一份开土记录。
              </Typography>
            </Box>
          ) : (
            <>
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  mb: 1.5,
                  flexWrap: 'wrap',
                }}
              >
                <Button
                  variant="outlined"
                  size="small"
                  onClick={() => {
                    const d = sortDir === 'asc' ? 'desc' : 'asc';
                    setSortDir(d);
                    persist(sortRecordsByHole(records, d));
                    setSnack({
                      msg: '已按孔号' + (d === 'asc' ? '升序' : '降序') + '排序',
                      sev: 'success',
                    });
                  }}
                >
                  按孔号排序 {sortDir === 'asc' ? '▲' : '▼'}
                </Button>
                <Typography variant="caption" color="text.secondary">
                  导入的记录顺序乱可在此一键排好；也可用每条右侧 ↑/↓ 手动挪
                </Typography>
              </Box>

              <Stack spacing={1.5}>
                {records.map((rec, idx) => {
                  const disturb = disturbCount(rec);
                  const intact = rec.samples.length - disturb;
                  // 孔级试验冲突：有冲突的土样条数（与土样卡片/批量勾选同一套判定规则，
                  // 2026-11-02 用户需求：进编辑前在孔号卡片上即可一眼看到）
                  const conflictN = recordConflictCount(rec);
                  const isSel = selectedSet.has(rec.id);
                  return (
                    <Card
                      key={rec.id}
                      variant="outlined"
                      onClick={
                        selectMode ? () => toggleSelect(rec.id) : () => openExisting(rec)
                      }
                      sx={{
                        cursor: 'pointer',
                        position: 'relative',
                        overflow: 'hidden',
                        borderColor: isSel ? 'primary.main' : 'divider',
                        // 左侧色条只标记「需要处理」的异常（试验冲突）。
                        // 扰动是正常业务属性（多数孔都有扰动样），不再占用红色，
                        // 否则红色同时表示三件事，真正的冲突就淹没在里面。
                        borderLeft: (t) =>
                          `4px solid ${
                            conflictN > 0 ? t.palette.error.main : t.palette.primary.main
                          }`,
                        bgcolor: isSel
                          ? (t) => alpha(t.palette.primary.main, 0.06)
                          : 'background.paper',
                        transition: 'box-shadow .2s ease, transform .2s ease',
                        '&:hover': { boxShadow: 3, transform: 'translateY(-1px)' },
                      }}
                    >
                      {/* 标题行放「孔名 + 冲突标志 + 扰动」，右侧图标与标题同一行：
                          这样信息行能占满整卡宽度，长工程编号不再折成三行。
                          冲突已简化为一枚圆标，让出的宽度正好放回扰动条数 */}
                      <Box sx={{ p: 1.5 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                          <Typography
                            fontWeight={700}
                            noWrap
                            sx={{
                              flexShrink: 1,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {recordTitle(rec.name)}
                          </Typography>
                          {/* 试验冲突标志：只写「冲突」不带条数——列表里只需要
                              知道「有没有、要不要点进去看」，具体哪几项冲突进编辑页。
                              高度与「扰动」chip 同为 20px，两者并排不错位 */}
                          {conflictN > 0 && (
                            <Chip
                              size="small"
                              icon={<WarningAmberIcon sx={{ fontSize: 14 }} />}
                              label="冲突"
                              color="error"
                              aria-label="该孔存在试验冲突"
                              sx={{
                                flexShrink: 0,
                                height: 20,
                                '& .MuiChip-label': { px: 0.5 },
                                '& .MuiChip-icon': { ml: 0.5, mr: -0.25 },
                              }}
                            />
                          )}
                          <Box
                            sx={{
                              ml: 'auto',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 0.25,
                              flexShrink: 0,
                            }}
                          >
                          {selectMode ? (
                            <Checkbox
                              edge="end"
                              checked={isSel}
                              onChange={() => toggleSelect(rec.id)}
                              onClick={(e) => e.stopPropagation()}
                            />
                          ) : (
                            <>
                              <IconButton
                                size="small"
                                aria-label="上移"
                                disabled={idx === 0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  moveRecord(idx, -1);
                                }}
                              >
                                <KeyboardArrowUpIcon fontSize="small" />
                              </IconButton>
                              <IconButton
                                size="small"
                                aria-label="下移"
                                disabled={idx === records.length - 1}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  moveRecord(idx, 1);
                                }}
                              >
                                <KeyboardArrowDownIcon fontSize="small" />
                              </IconButton>
                              <IconButton
                                size="small"
                                color="error"
                                aria-label="删除"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openDeleteConfirm(rec);
                                }}
                              >
                                <DeleteIcon />
                              </IconButton>
                            </>
                          )}
                          </Box>
                        </Box>
                        <Typography
                          variant="body2"
                          color="text.secondary"
                          // keep-all：中文默认可以在任意两字之间折行，会把「孔号：」拆成
                          // 「孔」「号：」两行；只在分隔符处折行，超长段落再用 break-word 兜底
                          sx={{
                            mt: 0.5,
                            wordBreak: 'keep-all',
                            overflowWrap: 'break-word',
                          }}
                        >
                          {`${MODE_LABELS[rec.mode]} ｜ 工程编号：${
                            rec.engineering.projectCode || '—'
                          } ｜ 孔号：${rec.engineering.holeCode || '—'} ｜ 土样 ${
                            rec.samples.length
                          } 条 ｜ `}
                          {/* 原状/扰动是本卡最有决策价值的一组数（决定要不要求原状样），
                              从标题行的 chip 挪到这里后加重字色与字重；
                              扰动为 0 时保持次要色，避免「0」也抢注意力 */}
                          <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
                            <Box component="span" sx={{ fontWeight: 700, color: 'text.primary' }}>
                              {`原状 ${intact}`}
                            </Box>
                            <Box component="span" sx={{ mx: 0.5, color: 'text.disabled' }}>
                              ·
                            </Box>
                            <Box
                              component="span"
                              sx={
                                disturb > 0
                                  ? { fontWeight: 700, color: 'secondary.dark' }
                                  : { color: 'text.secondary' }
                              }
                            >
                              {`扰动 ${disturb}`}
                            </Box>
                          </Box>
                          {selectMode ? '（点按选择）' : ''}
                        </Typography>
                      </Box>
                    </Card>
                  );
                })}
              </Stack>
            </>
          )}
        </Container>
        <Fab
          color="primary"
          aria-label="add"
          sx={{
            position: 'fixed',
            bottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
            right: 24,
          }}
          onClick={() => setModeDialogOpen(true)}
        >
          <AddIcon />
        </Fab>
      </Box>
    );
  };

  // ---------- 编辑视图 ----------
  const renderEditor = () => {
    if (!editing) return null;
    return (
      <Box sx={{ pb: 10, minHeight: '100vh' }}>
        <AppBar position="sticky">
          <Toolbar>
            <IconButton
              edge="start"
              color="inherit"
              aria-label="返回（自动保存）"
              onClick={() => void autoSaveAndBack()}
            >
              <ArrowBackIcon />
            </IconButton>
            <Typography variant="h6" sx={{ flexGrow: 1 }}>
              编辑记录
            </Typography>
          </Toolbar>
        </AppBar>

        <Container maxWidth="sm" sx={{ py: 2 }}>
          <TextField
            label="记录名称（便于区分）"
            fullWidth
            margin="normal"
            value={editing.name}
            onChange={(e) => updateEditing({ name: e.target.value })}
          />

          <EngineeringInfoForm
            value={editing.engineering}
            onChange={handleEngineeringChange}
          />

          <Divider sx={{ my: 2 }} />

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              mb: 1,
            }}
          >
            <Typography variant="subtitle1">土样列表（{editing.samples.length}）</Typography>
            <Button variant="outlined" startIcon={<AddIcon />} onClick={openNewSample}>
              添加土样
            </Button>
          </Box>

          {/* 批量添加土样：按孔号自动编号 */}
          <Box
            sx={{
              mb: 1.5,
              p: 1.5,
              border: '1px dashed',
              borderColor: 'divider',
              borderRadius: RADIUS.tile,
              bgcolor: 'background.default',
            }}
          >
            {/* 输入框与按钮单独一行并禁止收缩，避免窄屏下输入框被压扁、标签截断成「批…」 */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <TextField
                label="批量数量"
                type="number"
                size="small"
                value={batchCount}
                onChange={(e) => setBatchCount(e.target.value)}
                inputProps={{ min: 1 }}
                sx={{ width: 112, flexShrink: 0 }}
              />
              <Button variant="contained" onClick={addBatchSamples} sx={{ flexShrink: 0 }}>
                添加 {Math.max(1, Math.floor(Number(batchCount)) || 1)} 个
              </Button>
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              土号按孔号自动生成（如 孔号 ZK1 → ZK1-1…；孔号为空 → -1…）
            </Typography>
          </Box>

          {/* 批量勾选：试验项目 / 扰动土 矩阵对话框 */}
          <Box sx={{ mb: 2 }}>
            <Button
              variant="outlined"
              color="secondary"
              onClick={() => setBatchCheckOpen(true)}
              disabled={editing.samples.length === 0}
            >
              批量勾选（试验/扰动）
            </Button>
          </Box>

          {editing.samples.map((s, idx) => {
            const isDisturb = s.disturbance === '扰动';
            // 扰动土 + 固结/渗透/剪切/三轴 等不兼容试验项：在卡片上显著提示
            const conflictedTests = disturbedTestConflicts(s);
            // 剪切 / 渗透互斥冲突：①渗透与剪切同时勾选 ②饱固快剪与自然快剪同时勾选
            const shearPermConflicts: string[] = [];
            if (isPermQuickConflict(s)) shearPermConflicts.push('渗透与剪切同时勾选');
            if (isQuickShearBothConflict(s)) shearPermConflicts.push('饱固快剪与自然快剪同时勾选');
            return (
              <Card
                key={s.id}
                variant="outlined"
                sx={{
                  mb: 1.5,
                  position: 'relative',
                  overflow: 'hidden',
                  borderColor: 'divider',
                  borderLeft: (t) =>
                    `4px solid ${isDisturb ? t.palette.error.main : t.palette.primary.main}`,
                  transition: 'box-shadow .2s ease, transform .2s ease',
                  '&:hover': { boxShadow: 3, transform: 'translateY(-1px)' },
                }}
              >
                <Box sx={{ p: 1.5, pl: 2 }}>
                  <Box
                    sx={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        flexWrap: 'wrap',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      <Typography
                        fontWeight={700}
                        sx={isDisturb ? { color: 'error.main' } : undefined}
                      >
                        土号 {s.soilNumber || '(未填)'}
                      </Typography>
                      <Chip
                        size="small"
                        label={isDisturb ? '扰动' : '原状'}
                        color={isDisturb ? 'error' : 'primary'}
                        variant="outlined"
                      />
                      {(!s.siltySand || s.siltySand === 'none') &&
                        (s.il ?? '').trim() === '' &&
                        (s.ip ?? '').trim() === '' && (
                          <Chip
                            size="small"
                            label="未描述"
                            color="default"
                            variant="outlined"
                          />
                        )}
                    </Box>
                    {/* 图标区固定不收缩：插入 → 相机 → 编辑 → 红删除；相机不紧挨红删除，降低误触 */}
                    <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                      <IconButton
                        aria-label="在此前插入土样"
                        onClick={() => openInsertSample(idx)}
                        sx={{ p: 1, width: 40, height: 40 }}
                      >
                        <PlaylistAddIcon sx={{ fontSize: 20 }} />
                      </IconButton>
                      <SamplePhotoButton
                        sampleId={s.id}
                        soilNumber={s.soilNumber ?? ''}
                        projectCode={editing.engineering?.projectCode ?? ''}
                        inputAriaLabel="拍摄或选择卡片土样照片"
                        onMessage={(msg, sev) => setSnack({ msg, sev })}
                      />
                      <IconButton
                        aria-label="编辑"
                        onClick={() => openEditSample(idx)}
                        sx={{ p: 1, width: 40, height: 40 }}
                      >
                        <EditIcon sx={{ fontSize: 20 }} />
                      </IconButton>
                      <IconButton
                        color="error"
                        aria-label="删除"
                        onClick={() => openDeleteSampleConfirm(idx)}
                        sx={{ p: 1, width: 40, height: 40 }}
                      >
                        <DeleteIcon sx={{ fontSize: 20 }} />
                      </IconButton>
                    </Box>
                  </Box>

                  {/* 扰动土试验项目冲突：卡片上显著提示，点击可直接进入修改 */}
                  {conflictedTests.length > 0 && (
                    <Alert
                      severity="warning"
                      onClick={() => openEditSample(idx)}
                      sx={sampleConflictAlertSx}
                    >
                      <Typography variant="body2" fontWeight={700}>
                        试验项目冲突：扰动土不应做 {conflictedTests.join('、')}
                      </Typography>
                      <Typography variant="caption" display="block">
                        扰动土仅适用「物性」「颗分」，点此修改
                      </Typography>
                    </Alert>
                  )}

                  {/* 剪切 / 渗透判定冲突：与批量勾选对话框的标红规则一致，同样在卡片上提示 */}
                  {shearPermConflicts.length > 0 && (
                    <Alert
                      severity="warning"
                      onClick={() => openEditSample(idx)}
                      sx={sampleConflictAlertSx}
                    >
                      <Typography variant="body2" fontWeight={700}>
                        试验项目冲突：{shearPermConflicts.join('；')}
                      </Typography>
                      <Typography variant="caption" display="block">
                        渗透与剪切、两种剪切一般不同时做，点此修改
                      </Typography>
                    </Alert>
                  )}

                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    土类：{s.soilType.join('、') || '—'} ｜ 实验：
                    {s.testItems.map((t) => testLabelMap.get(t) ?? t).join('、') || '—'}
                    {s.otherTestItems.length > 0 && (
                      <Box component="span" sx={{ color: 'secondary.main', fontWeight: 600 }}>
                        {' ｜ 其他：' + s.otherTestItems.join('、')}
                      </Box>
                    )}
                  </Typography>

                  {/* IL / Ip 信息格：点击直接进入录入并定位到对应输入框，避免手机上滑误触试验项目 */}
                  <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                    <Box onClick={() => openEditSample(idx, 'il')} sx={infoTileSx}>
                      <Typography variant="caption" color="text.secondary" display="block">
                        IL 液性指数
                      </Typography>
                      <Typography fontWeight={600}>{s.il || '—'}</Typography>
                    </Box>
                    <Box onClick={() => openEditSample(idx, 'ip')} sx={infoTileSx}>
                      <Typography variant="caption" color="text.secondary" display="block">
                        Ip 塑性指数
                      </Typography>
                      <Typography fontWeight={600}>{s.ip || '—'}</Typography>
                    </Box>
                  </Box>

                  {/* 扰动土 / 粉砂判定 信息格：与 IL/Ip 一致，点击直接进入录入并定位到对应选项组 */}
                  <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                    <Box onClick={() => openEditSample(idx, 'disturbance')} sx={infoTileSx}>
                      <Typography variant="caption" color="text.secondary" display="block">
                        扰动土
                      </Typography>
                      <Typography
                        fontWeight={600}
                        sx={isDisturb ? { color: 'error.main' } : undefined}
                      >
                        {s.disturbance || '—'}
                      </Typography>
                    </Box>
                    <Box onClick={() => openEditSample(idx, 'siltySand')} sx={infoTileSx}>
                      <Typography variant="caption" color="text.secondary" display="block">
                        粉砂判定
                      </Typography>
                      <Typography fontWeight={600}>
                        {s.siltySand && s.siltySand !== 'none'
                          ? siltySandSymbol(s.siltySand)
                          : '—'}
                      </Typography>
                    </Box>
                  </Box>
                </Box>
              </Card>
            );
          })}

          {editing.samples.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              暂无土样，点击“添加土样”开始录入。
            </Typography>
          )}
        </Container>

        {/* 底部保存栏 */}
        <Box
          sx={{
            position: 'fixed',
            bottom: 0,
            left: 0,
            right: 0,
            px: 1.5,
            py: 1.5,
            pb: 'calc(12px + env(safe-area-inset-bottom, 0px))',
            bgcolor: 'background.paper',
            borderTop: 1,
            borderColor: 'divider',
          }}
        >
          <Container maxWidth="sm">
            <Button variant="contained" fullWidth size="large" onClick={saveEditing}>
              保存记录
            </Button>
          </Container>
        </Box>

        <SampleDialog
          open={sampleDialogOpen}
          mode={editing.mode}
          initial={editingSample}
          autoFocusField={sampleFocusField}
          title={insertIndex !== null ? '插入土样' : '土样录入'}
          onSave={saveSample}
          onClose={() => {
            setSampleDialogOpen(false);
            setInsertIndex(null);
            setEditingSampleIsNew(false);
          }}
          customTestItems={editing.customTestItems ?? []}
          onAddCustomTestItem={(name) => {
            const t = name.trim();
            const cur = editing.customTestItems ?? [];
            if (t && !cur.includes(t)) updateEditing({ customTestItems: [...cur, t] });
          }}
          onRemoveCustomTestItem={(name) =>
            updateEditing({ customTestItems: (editing.customTestItems ?? []).filter((x) => x !== name) })
          }
          testColumns={recordTestColumns(editing)}
          projectCode={editing.engineering?.projectCode ?? ''}
          isNewSample={editingSampleIsNew}
        />

        <BatchCheckDialog
          open={batchCheckOpen}
          samples={editing.samples}
          onSave={(updated) => updateEditing({ samples: updated })}
          onClose={() => setBatchCheckOpen(false)}
          customTestItems={editing.customTestItems ?? []}
          onCustomTestItemsChange={(items) => updateEditing({ customTestItems: items })}
          testColumns={recordTestColumns(editing)}
        />
      </Box>
    );
  };

  return (
    <Box sx={{ minHeight: '100vh' }}>
      {view === 'list' ? renderList() : renderEditor()}

      <ModeSelectDialog
        open={modeDialogOpen}
        onSelect={handleModeSelect}
        onClose={() => setModeDialogOpen(false)}
      />

      <NewRecordSetupDialog
        open={setupOpen}
        mode={pendingMode ?? 'A'}
        onConfirm={handleSetupConfirm}
        onClose={() => {
          setSetupOpen(false);
          setPendingMode(null);
        }}
      />

      <ImportDeliveryDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={async (recs) => {
          await persist([...records, ...recs]);
          setImportOpen(false);
          setSnack({ msg: `已导入 ${recs.length} 份记录`, sev: 'success' });
        }}
      />

      <ExportSelectDialog
        open={exportOpen}
        mode={exportMode}
        records={records}
        onClose={() => setExportOpen(false)}
        onExport={handleExportSelected}
      />

      {/* CMA 设置：自定义 PDF 页眉的版本行与文件编号（本机持久化） */}
      <CmaSettingsDialog
        open={cmaOpen}
        value={cmaHeader}
        onClose={() => setCmaOpen(false)}
        onSave={async (next) => {
          try {
            const saved = await saveCmaHeader(next);
            setCmaHeader(saved);
            setSnack({ msg: '页眉已更新，之后导出的 PDF 将使用新文头', sev: 'success' });
          } catch (e: any) {
            setSnack({ msg: '页眉保存失败：' + (e?.message ?? String(e)), sev: 'error' });
          }
        }}
      />

      {/* 土样卡片红删除：二次确认，可选同步删除该土样的留档照片 */}
      <Dialog
        open={!!deleteSampleTarget}
        onClose={() => setDeleteSampleTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>删除土样</DialogTitle>
        <DialogContent>
          <div>确定删除土样 {deleteSampleTarget?.sample.soilNumber || '(未填)'} 吗？此操作不可撤销。</div>
          {deleteSamplePhotoCount > 0 && (
            <Box sx={{ mt: 1.5 }}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={deleteSampleWithPhotos}
                    onChange={(e) => setDeleteSampleWithPhotos(e.target.checked)}
                  />
                }
                label={`同步删除该土样的 ${deleteSamplePhotoCount} 张留档照片`}
              />
              <Typography variant="caption" color="text.secondary" display="block">
                照片仅保存在本机浏览器内部，不勾选则保留。
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteSampleTarget(null)}>取消</Button>
          <Button color="error" onClick={() => void handleDeleteSample()}>
            删除
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!deleteRecord} onClose={() => setDeleteRecord(null)}>
        <DialogTitle>删除记录</DialogTitle>
        <DialogContent>
          <div>确定删除「{deleteRecord?.name}」吗？此操作不可撤销。</div>
          {deletePhotoCount > 0 && (
            <Box sx={{ mt: 1.5 }}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={deleteWithPhotos}
                    onChange={(e) => setDeleteWithPhotos(e.target.checked)}
                  />
                }
                label={`同步删除该孔的 ${deletePhotoCount} 张留档照片`}
              />
              <Typography variant="caption" color="text.secondary" display="block">
                照片仅保存在本机浏览器内部，删除记录不会自动清理；不勾选则保留。
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteRecord(null)}>取消</Button>
          <Button color="error" onClick={handleDeleteRecord}>
            删除
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!batchConfirm} onClose={() => setBatchConfirm(null)}>
        <DialogTitle>确认删除</DialogTitle>
        <DialogContent>
          <div>
            {batchConfirm === 'all'
              ? '确定清空全部记录吗？此操作不可撤销。'
              : `确定删除选中的 ${selected.length} 份记录吗？此操作不可撤销。`}
          </div>
          {batchPhotoCount > 0 && (
            <Box sx={{ mt: 1.5 }}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={batchWithPhotos}
                    onChange={(e) => setBatchWithPhotos(e.target.checked)}
                  />
                }
                label={`同步删除选中的 ${batchPhotoCount} 张留档照片`}
              />
              <Typography variant="caption" color="text.secondary" display="block">
                照片仅保存在本机浏览器内部，删除记录不会自动清理；不勾选则保留。
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBatchConfirm(null)}>取消</Button>
          <Button
            color="error"
            onClick={async () => {
              if (batchConfirm === 'all') await clearAll();
              else await deleteSelected();
              setBatchConfirm(null);
            }}
          >
            删除
          </Button>
        </DialogActions>
      </Dialog>

      {/* 批量修改开土日期（选择模式）：写入各记录工程信息，后续导出均生效 */}
      <Dialog
        open={batchDateOpen}
        onClose={() => setBatchDateOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>批量修改开土日期</DialogTitle>
        <DialogContent>
          <Typography
            variant="caption"
            color="text.secondary"
            display="block"
            sx={{ mb: 1.5, lineHeight: 1.7 }}
          >
            将把已选 {selected.length} 份记录的开土日期统一改为该日期，并立即写入本机记录；
            之后导出 PDF / Word 都使用它。留空应用则清空这些记录的开土日期。
          </Typography>
          <TextField
            autoFocus
            label="开土日期"
            type="date"
            fullWidth
            value={batchDate}
            onChange={(e) => setBatchDate(e.target.value)}
            disabled={selected.length === 0}
            InputLabelProps={{ shrink: true }}
            helperText="应用后写入选中的记录；留空即清空日期（适合手写日期后补的场景）"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBatchDateOpen(false)}>取消</Button>
          <Button
            variant="contained"
            disabled={selected.length === 0}
            onClick={() => void applyBatchDate()}
          >
            应用
          </Button>
        </DialogActions>
      </Dialog>

      {/* 批量填写工程编号（选择模式）：写入各记录工程信息，后续导出均生效 */}
      <Dialog
        open={batchCodeOpen}
        onClose={() => setBatchCodeOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>批量填写工程编号</DialogTitle>
        <DialogContent>
          <Typography
            variant="caption"
            color="text.secondary"
            display="block"
            sx={{ mb: 1.5, lineHeight: 1.7 }}
          >
            将把已选 {selected.length} 份记录的工程编号统一改为该编号，并立即写入本机记录；
            之后导出 PDF / Word / Excel 表头与文件名都使用它。
          </Typography>
          <TextField
            autoFocus
            label="工程编号"
            type="text"
            fullWidth
            value={batchCode}
            onChange={(e) => setBatchCode(e.target.value)}
            disabled={selected.length === 0}
            helperText="应用后写入选中的记录，例如 26T123 或 EX26T2211"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBatchCodeOpen(false)}>取消</Button>
          <Button
            variant="contained"
            disabled={!batchCode.trim() || selected.length === 0}
            onClick={() => void applyBatchCode()}
          >
            应用
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={!!snack.msg}
        autoHideDuration={3000}
        onClose={() => setSnack({ msg: '', sev: 'info' })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={snack.sev} variant="filled">
          {snack.msg}
        </Alert>
      </Snackbar>
    </Box>
  );
}
