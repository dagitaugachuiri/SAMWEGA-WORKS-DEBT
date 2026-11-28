import { useState, useEffect } from 'react';
import Layout from '../components/Layout';
import { useRouter } from 'next/router';
import { ArrowLeft, Plus, Trash2, Edit } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { apiService } from '../lib/api';
import { clearBanksCache } from '../lib/useBanks';

export default function ManageResources() {
  const router = useRouter();

  const [vehicles, setVehicles] = useState([]);
  const [salesReps, setSalesReps] = useState([]);
  const [banks, setBanks] = useState([]);
  const [showInput, setShowInput] = useState(null); // "vehicle" | "rep" | "bank" | null
  const [inputValue, setInputValue] = useState('');

  // Load from API
  useEffect(() => {
    const loadData = async () => {
      try {
        const vRes = await apiService.config.getVehicles();
        const rRes = await apiService.config.getSalesReps();
        if (vRes.data.success) setVehicles(vRes.data.data);
        if (rRes.data.success) setSalesReps(rRes.data.data);
        try {
          const bRes = await apiService.config.getBanks();
          if (bRes.data.success) setBanks(bRes.data.data);
        } catch (bankErr) {
          console.error('Error loading banks:', bankErr);
        }
      } catch (err) {
        console.error('Error loading data:', err);
        toast.error('Failed to load data');
      }
    };
    loadData();
  }, []);

  const handleAdd = async () => {
    if (!inputValue.trim()) return toast.error('Value required');

    try {
      if (showInput === 'vehicle') {
        const response = await apiService.config.addVehicle(inputValue);
        if (response.data.success) {
          setVehicles([...vehicles, response.data.data]);
          toast.success('Vehicle added');
        }
      } else if (showInput === 'rep') {
        const response = await apiService.config.addSalesRep(inputValue);
        if (response.data.success) {
          setSalesReps([...salesReps, response.data.data]);
          toast.success('Sales rep added');
        }
      } else if (showInput === 'bank') {
        const response = await apiService.config.addBank(inputValue);
        if (response.data.success) {
          setBanks([...banks, response.data.data]);
          clearBanksCache();
          toast.success('Bank added');
        }
      }
      setInputValue('');
      setShowInput(null);
    } catch (err) {
      toast.error('Error adding: ' + (err.response?.data?.error || err.message));
    }
  };

  const deleteVehicle = async (id) => {
    try {
      const response = await apiService.config.deleteVehicle(id);
      if (response.data.success) {
        setVehicles(vehicles.filter((v) => v.id !== id));
        toast.success('Vehicle deleted');
      }
    } catch (err) {
      toast.error('Error deleting vehicle');
    }
  };

  const deleteSalesRep = async (id) => {
    try {
      const response = await apiService.config.deleteSalesRep(id);
      if (response.data.success) {
        setSalesReps(salesReps.filter((r) => r.id !== id));
        toast.success('Sales rep deleted');
      }
    } catch (err) {
      toast.error('Error deleting sales rep');
    }
  };

  const deleteBank = async (id) => {
    try {
      const response = await apiService.config.deleteBank(id);
      if (response.data.success) {
        setBanks(banks.filter((b) => b.id !== id));
        clearBanksCache();
        toast.success('Bank deleted');
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Error deleting bank');
    }
  };

  return (
    <Layout>
      <div className="min-h-screen bg-gray-50">
        <header className="bg-white shadow-sm border-b border-gray-200">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex items-center justify-between h-16">
              <button
                onClick={() => router.push('/create-debt')}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-md hover:bg-gray-100"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <h1 className="text-xl font-semibold text-gray-900">
                Manage Sales Reps, Vehicles & Banks
              </h1>
            </div>
          </div>
        </header>

        <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-10">
          {/* Vehicles */}
          <div className="bg-white shadow rounded-lg p-6">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-medium">Vehicles</h2>
              <button
                onClick={() => setShowInput('vehicle')}
                className="btn-primary flex items-center space-x-2"
              >
                <Plus className="h-4 w-4" />
                <span>Add Vehicle</span>
              </button>
            </div>
            <ul className="divide-y divide-gray-200">
              {vehicles.map((vehicle) => (
                <li
                  key={vehicle.id}
                  className="flex justify-between items-center py-2"
                >
                  <span>{vehicle.plateNumber}</span>
                  <div className="flex space-x-2">
                    <button
                      onClick={() => deleteVehicle(vehicle.id)}
                      className="p-1 text-red-600 hover:bg-red-50 rounded"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {/* Sales Reps */}
          <div className="bg-white shadow rounded-lg p-6">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-medium">Sales Representatives</h2>
              <button
                onClick={() => setShowInput('rep')}
                className="btn-primary flex items-center space-x-2"
              >
                <Plus className="h-4 w-4" />
                <span>Add Sales Rep</span>
              </button>
            </div>
            <ul className="divide-y divide-gray-200">
              {salesReps.map((rep) => (
                <li
                  key={rep.id}
                  className="flex justify-between items-center py-2"
                >
                  <span>{rep.name}</span>
                  <div className="flex space-x-2">
                    <button
                      onClick={() => deleteSalesRep(rep.id)}
                      className="p-1 text-red-600 hover:bg-red-50 rounded"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {/* Banks */}
          <div className="bg-white shadow rounded-lg p-6">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-lg font-medium">Banks / Wallets</h2>
              <button
                onClick={() => setShowInput('bank')}
                className="btn-primary flex items-center space-x-2"
              >
                <Plus className="h-4 w-4" />
                <span>Add Bank</span>
              </button>
            </div>
            <p className="text-sm text-gray-500 mb-2">
              Only admins can add or remove bank wallets
            </p>
            <ul className="divide-y divide-gray-200">
              {banks.map((bank) => (
                <li
                  key={bank.id}
                  className="flex justify-between items-center py-2"
                >
                  <span>{bank.name}</span>
                  <div className="flex space-x-2">
                    <button
                      onClick={() => deleteBank(bank.id)}
                      className="p-1 text-red-600 hover:bg-red-50 rounded"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </main>

        {/* Custom Input Modal */}
        {showInput && (
          <div className="fixed inset-0 flex items-center justify-center bg-black bg-opacity-30">
            <div className="bg-white rounded-lg shadow-lg p-6 w-80">
              <h2 className="text-lg font-semibold mb-4">
                {showInput === 'vehicle' ? 'Add Vehicle' : showInput === 'bank' ? 'Add Bank' : 'Add Sales Rep'}
              </h2>
              <input
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder={
                  showInput === 'vehicle' ? 'Enter Plate Number' : showInput === 'bank' ? 'Enter Bank Name' : 'Enter Name'
                }
                className="w-full border rounded p-2 mb-4"
              />
              <div className="flex justify-end space-x-2">
                <button
                  onClick={() => {
                    setShowInput(null);
                    setInputValue('');
                  }}
                  className="px-4 py-2 bg-gray-200 rounded"
                >
                  Cancel
                </button>
                <button
                  onClick={handleAdd}
                  className="px-4 py-2 bg-blue-600 text-white rounded"
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
