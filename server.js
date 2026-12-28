const express = require('express');
const mongoose = require('mongoose');
mongoose.pluralize(null);
const cors = require('cors');
require('dotenv').config();

// 1. Inicializamos la app PRIMERO (evita el error de Render)
const app = express();

// 2. Configuramos los middlewares y la app
app.use(express.json());
app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));
const path = require('path');
app.use(express.static(path.join(__dirname, 'public')));

// 3. Importamos y montamos las rutas de autenticación
const authRoutes = require('./routes/authRoutes'); 
app.use('/api/auth', authRoutes);

// 4. Importamos el resto de rutas y modelos que ya tenías funcionando
const clientRoutes = require('./routes/clientRoutes');
const loanRoutes = require('./routes/loanRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const CajaConfig = require('./models/CajaConfig');

const Client = require('./models/Client');
const Loan = require('./models/Loan');
const Payment = require('./models/Payment');

// Esquema para Gastos / Pasivos Bancarios y Movimientos
const ExpenseSchema = new mongoose.Schema({
    descripcion: { type: String, required: true },
    monto: { type: Number, required: true },
    categoria: { type: String, default: 'Cuota Banco' },
    origen: { type: String, enum: ['banco', 'propio'], default: 'propio' }, // <--- Nuevo campo clave
    fecha: { type: Date, default: Date.now }
});
const Expense = mongoose.model('Expense', ExpenseSchema, 'Gastos');

app.use('/api/clients', clientRoutes);
app.use('/api/loans', loanRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/caja', require('./routes/cajaRoutes'));

let cajaInicialPropia = 0;
let cajaInicialBanco = 0;

// Obtener estadísticas globales
app.get('/api/stats', async (req, res) => {
    try {
        const prestamos = await Loan.find();
        const pagos = await Payment.find();
        const gastos = await Expense.find();

        // 1. Buscamos todas las inyecciones guardadas en el historial
        const inyecciones = await CajaConfig.find({});

        // 2. Sumamos por separado las de origen propio y las del banco
        const cajainicialPropia = inyecciones
            .filter(i => i.origen === 'propio')
            .reduce((acc, curr) => acc + curr.montoInicial, 0);

        const cajainicialBanco = inyecciones
            .filter(i => i.origen === 'banco')
            .reduce((acc, curr) => acc + curr.montoInicial, 0);

        const totalInyectado = cajainicialPropia + cajainicialBanco;

        let totalPrestado = 0;
        let totalSaldoPendiente = 0;
        let totalMontoConIntereses = 0;

        prestamos.forEach(p => {
            totalPrestado += p.montoPrestado || 0;
            totalSaldoPendiente += p.saldoPendiente || 0;
            totalMontoConIntereses += p.montoTotal || 0;
        });

        let totalRecaudoAbonos = 0;
        pagos.forEach(p => {
            totalRecaudoAbonos += p.montoPago || 0;
        });

        let totalGastosBancarios = 0;
        let totalGastosPropios = 0;
        gastos.forEach(g => {
    const cat = (g.categoria || '').toLowerCase();
    const montoG = Number(g.monto || 0);
    
    if (cat.includes('banco') || cat.includes('externo')) {
        totalGastosBancarios += montoG;
    } else {
        totalGastosPropios += montoG;
    }
});

        const totalInteresesProyectados = totalMontoConIntereses - totalPrestado;

        // Usamos el total inyectado correctamente
        const cajaTotalInicial = totalInyectado;
        const cajaDisponible = cajaTotalInicial + totalRecaudoAbonos - totalPrestado - totalGastosBancarios - totalGastosPropios;

        res.json({
            cajainicial: cajaTotalInicial,
            cajainicialPropia: cajainicialPropia,
            cajainicialBanco: cajainicialBanco,
            cajaDisponible,
            totalPrestado,
            totalSaldoPendiente,
            totalRecaudoAbonos,
            totalGastosBancarios,
            totalGastosPropios,
            totalInteresesProyectados,
            prestamosActivos: prestamos.filter(p => p.saldoPendiente > 0).length
        });

    } catch (err) {
        res.status(500).json({ mensaje: err.message });
    }
});

// Rutas para Gastos / Pasivos Bancarios
app.get('/api/expenses', async (req, res) => {
    try {
        const gastos = await Expense.find().sort({ fecha: -1 });
        res.json(gastos);
    } catch (err) {
        res.status(500).json({ mensaje: err.message });
    }
});

app.post('/api/expenses', async (req, res) => {
    try {
        const { descripcion, monto, categoria, origen } = req.body;
        const nuevoGasto = new Expense({ 
            descripcion, 
            monto: Number(monto), 
            categoria,
            origen: origen || 'propio' // Si no se envía, por defecto toma 'propio'
        });
        await nuevoGasto.save();
        res.status(201).json(nuevoGasto);
    } catch (err) {
        res.status(400).json({ mensaje: err.message });
    }
});

app.delete('/api/expenses/:id', async (req, res) => {
    try {
        await Expense.findByIdAndDelete(req.params.id);
        res.json({ mensaje: 'Gasto/Pago eliminado' });
    } catch (err) {
        res.status(500).json({ mensaje: err.message });
    }
});

// Endpoint para Copia de Seguridad (Backup completo JSON)
app.get('/api/backup', async (req, res) => {
    try {
        const clientes = await Client.find();
        const prestamos = await Loan.find();
        const pagos = await Payment.find();
        const gastos = await Expense.find();

        const backupData = {
            fechaBackup: new Date(),
            cajaInicial,
            clientes,
            prestamos,
            pagos,
            gastos
        };

        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename=Backup_PyS_${new Date().toISOString().slice(0,10)}.json`);
        res.json(backupData);
    } catch (err) {
        res.status(500).json({ mensaje: err.message });
    }
});
// actualizacion de clientes
app.put('/actualizar-cliente', async (req, res) => {
    try {
        const { nombreOriginal, nuevoNombre, nuevaCedula, nuevaTelefono, nuevaDireccion } = req.body;
        
        console.log("Buscando al cliente:", nombreOriginal);

        // Búsqueda flexible: encuentra al cliente aunque tenga variaciones menores o espacios
        const regexNombre = new RegExp(nombreOriginal.trim(), 'i');

        const resultado = await Client.findOneAndUpdate(
            { nombre: { $regex: regexNombre } },
            { 
                nombre: nuevoNombre, 
                cedula: nuevaCedula, 
                telefono: nuevaTelefono, 
                direccion: nuevaDireccion 
            },
            { new: true }
        );

        if (!resultado) {
            return res.status(404).json({ exito: false, mensaje: "Cliente no encontrado en la base de datos." });
        }

        res.json({ exito: true, mensaje: "¡Cliente actualizado correctamente!" });
    } catch (error) {
        console.error("Error al actualizar el cliente:", error);
        res.status(500).json({ exito: false, mensaje: "Error interno en el servidor." });
    }
});

const PORT = process.env.PORT || 10000;
const MONGO_URI = process.env.MONGO_URI 

mongoose.connect(MONGO_URI)
    .then(() => {
        console.log('✅ Conectado exitosamente a MongoDB');
        app.listen(PORT, () => {
            console.log(`🚀 Servidor listo en http://localhost:${PORT}`);
        });
    })
    .catch((err) => {
        console.error('❌ Error de conexión a MongoDB:', err.message);
    });